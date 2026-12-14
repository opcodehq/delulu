import assert from "node:assert/strict";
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
