import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { verifyCompletionWebhook } from "../index.js";

// Signed by the Svix SDK using a synthetic endpoint key, shared with the wheel.
const { stamp, secret, events } = JSON.parse(
	readFileSync(new URL("./completion-fixtures.json", import.meta.url), "utf8"),
);
const workspaceId = "workspace_fixture";
function verify(event, changes = {}) {
	return verifyCompletionWebhook({
		secret,
		workspaceId,
		headers: new Headers(event.headers),
		body: Buffer.from(event.body),
		...changes,
	});
}
test("accepts raw signed completions, key rotation and explicit analytics enrollment", async (t) => {
	t.mock.method(Date, "now", () => stamp * 1000);
	const headers = new Headers(events.post.headers);
	headers.set(
		"svix-signature",
		events.analytics.headers["svix-signature"] +
			" " +
			headers.get("svix-signature"),
	);
	const body = Buffer.from(events.post.body);
	const checked = verify(events.post, { headers, body });
	body.fill(0);
	assert.deepEqual(await checked, JSON.parse(events.post.body));
	await assert.rejects(verify(events.analytics));
	assert.deepEqual(
		await verify(events.analytics, { analytics: true }),
		JSON.parse(events.analytics.body),
	);
});
test("rejects changed bytes, wrong workspaces, invalid envelopes and stale or future delivery", async (t) => {
	let now = stamp;
	t.mock.method(Date, "now", () => now * 1000);
	const reject = (promise) =>
		assert.rejects(promise, { message: "Invalid completion webhook" });
	for (const change of [
		{ secret: "whsec_d3Jvbmc=" },
		{ secret: "" },
		{ workspaceId: "other" },
		{ body: Buffer.from(events.post.body.trim()) },
		{ body: new Uint8Array(65537) },
		{ headers: new Headers() },
	]) {
		await reject(verify(events.post, change));
	}
	for (const field of ["svix-id", "svix-timestamp", "svix-signature"]) {
		const headers = new Headers(events.post.headers);
		headers.append(field, headers.get(field));
		await reject(verify(events.post, { headers }));
	}
	for (const name of [
		"version",
		"badCount",
		"badWindow",
		"invalid",
		"id",
		"date",
		"status",
	])
		await reject(verify(events[name], { analytics: true }));
	for (const offset of [-301, 301]) {
		now = stamp + offset;
		await reject(verify(events.post));
	}
});

function signed(body) {
	const headers = new Headers(events.post.headers);
	const mac = createHmac("sha256", Buffer.from(secret.slice(6), "base64"));
	mac.update(headers.get("svix-id") + "." + stamp + ".");
	mac.update(body);
	headers.set("svix-signature", "v1," + mac.digest("base64"));
	return headers;
}

test("reads bounded signed bytes across chunks, including the exact limit", async (t) => {
	t.mock.method(Date, "now", () => stamp * 1000);
	const event = {
		...JSON.parse(events.post.body),
		occurredAt: "2024-02-29T23:59:59.000-02:00",
		label: "café",
	};
	const bytes = Buffer.from(JSON.stringify(event));
	const padded = Buffer.alloc(65536, 32);
	bytes.copy(padded);
	const split = bytes.indexOf("é") + 1;
	const body = new ReadableStream({
		start(controller) {
			controller.enqueue(padded.subarray(0, split));
			controller.enqueue(padded.subarray(split));
			controller.close();
		},
	});
	assert.deepEqual(
		await verify(events.post, { body, headers: signed(padded) }),
		event,
	);
	assert.equal(body.locked, false);
});

test(
	"cancels excess and stalled input without waiting for producer cleanup",
	{ timeout: 2000 },
	async (t) => {
		t.mock.method(Date, "now", () => stamp * 1000);
		for (const oversized of [true, false]) {
			let cancelled = false;
			const controller = new AbortController();
			const body = new ReadableStream({
				start(stream) {
					stream.enqueue(new Uint8Array(65536));
					if (oversized) stream.enqueue(Uint8Array.of(1));
				},
				cancel() {
					cancelled = true;
					return new Promise(() => {});
				},
			});
			const pending = verify(events.post, { body, signal: controller.signal });
			if (!oversized) controller.abort();
			await assert.rejects(pending, { message: "Invalid completion webhook" });
			assert.equal(cancelled, true);
			assert.equal(body.locked, false);
		}
	},
);

test("rejects invalid signed occurrence dates rather than rolling to the next day", async (t) => {
	t.mock.method(Date, "now", () => stamp * 1000);
	for (const occurredAt of [
		"2025-02-29T14:00:00Z",
		"2026-04-31T00:00:00Z",
		"2026-01-01T24:00:00Z",
		"0000-01-01T00:00:00Z",
	]) {
		const body = Buffer.from(
			JSON.stringify({ ...JSON.parse(events.post.body), occurredAt }),
		);
		await assert.rejects(verify(events.post, { body, headers: signed(body) }), {
			message: "Invalid completion webhook",
		});
	}
});

test("rejects failed, empty, or non-byte streams with a generic error", async (t) => {
	t.mock.method(Date, "now", () => stamp * 1000);
	for (const start of [
		(stream) => stream.error(new Error("private stream details")),
		(stream) => stream.close(),
		(stream) => stream.enqueue("private"),
	]) {
		const body = new ReadableStream({ start });
		await assert.rejects(verify(events.post, { body }), {
			message: "Invalid completion webhook",
		});
		assert.equal(body.locked, false);
	}
});
