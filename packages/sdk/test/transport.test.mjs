import assert from "node:assert/strict";
import test from "node:test";
import { createClient, DeluluProtocolError } from "../index.js";
import { parseSuccessBody, ResponseBodyFailure } from "../transport.js";

const params = { workspaceId: "workspace" };
const encoder = new TextEncoder();
const client = (fetch, options = {}) =>
	createClient({
		baseUrl: "https://fixture.invalid",
		token: "private-api-key",
		fetch,
		...options,
	});
const reason =
	(expected, write = false) =>
	(error) => {
		assert.ok(error instanceof DeluluProtocolError);
		assert.equal(error.reason, expected);
		assert.equal(error.mayHaveSucceeded, write);
		assert.ok(!error.message.includes("private"));
		assert.ok(!("cause" in error));
		if (write)
			assert.match(error.message, /verify the outcome before retrying/);
		return true;
	};

test("empty JSON success and undocumented success statuses never acknowledge a write", async () => {
	for (const [status, expected] of [
		[200, "empty_response"],
		[201, "unexpected_status"],
		[204, "unexpected_status"],
	]) {
		let calls = 0;
		const api = client(async () => {
			calls++;
			return new Response(null, {
				status,
				headers: { "x-request-id": "request-1", "retry-after": "30" },
			});
		});
		await assert.rejects(
			api.request("posts.remove", { params: { ...params, id: "post" } }),
			(error) => {
				reason(expected, true)(error);
				assert.equal(error.status, status);
				assert.equal(error.requestId, "request-1");
				assert.equal(error.retryAfter, "30");
				return true;
			},
		);
		assert.equal(calls, 1);
	}
	await assert.rejects(
		client(async () => new Response("   ", { status: 200 })).request(
			"posts.list",
			{ params },
		),
		reason("empty_response"),
	);
});

test("preserves documented JSON scalars and permits future empty responses only when explicitly documented", () => {
	assert.equal(parseSuccessBody(200, "null", { 200: "json" }), null);
	assert.equal(parseSuccessBody(200, "false", { 200: "json" }), false);
	assert.equal(parseSuccessBody(204, "", { 204: "empty" }), undefined);
	assert.throws(
		() => parseSuccessBody(200, "", { 204: "empty" }),
		(error) =>
			error instanceof ResponseBodyFailure &&
			error.reason === "unexpected_status",
	);
	assert.throws(
		() => parseSuccessBody(204, "{}", { 204: "empty" }),
		(error) =>
			error instanceof ResponseBodyFailure &&
			error.reason === "unexpected_body",
	);
});

test("counts actual UTF-8 bytes across chunks and releases the response reader", async () => {
	const encoded = encoder.encode('{"text":"😺"}');
	let response;
	const api = client(
		async () => {
			response = new Response(
				new ReadableStream({
					start(controller) {
						controller.enqueue(encoded.slice(0, 11));
						controller.enqueue(encoded.slice(11));
						controller.close();
					},
				}),
				{ headers: { "content-length": "999999999" } },
			);
			return response;
		},
		{ maxResponseBytes: encoded.byteLength },
	);
	assert.deepEqual(await api.request("posts.list", { params }), { text: "😺" });
	assert.equal(response.body.locked, false);
});

test("cancels oversized success and error streams despite a false Content-Length", async () => {
	for (const status of [200, 503]) {
		let canceled = false;
		let requestSignal;
		let response;
		const api = client(
			async (_, init) => {
				requestSignal = init.signal;
				response = new Response(
					new ReadableStream({
						start(controller) {
							controller.enqueue(encoder.encode('"😺😺"'));
						},
						cancel() {
							canceled = true;
						},
					}),
					{ status, headers: { "content-length": "1" } },
				);
				return response;
			},
			{ maxResponseBytes: 8 },
		);
		await assert.rejects(
			api.request("posts.list", { params }),
			reason("response_too_large"),
		);
		assert.equal(canceled, true);
		assert.equal(requestSignal.aborted, true);
		assert.equal(response.body.locked, false);
	}
});

test("bounds response bytes by default even without Content-Length", async () => {
	let canceled = false;
	const api = client(
		async () =>
			new Response(
				new ReadableStream({
					start(controller) {
						controller.enqueue(new Uint8Array(8 * 1024 * 1024 + 1));
					},
					cancel() {
						canceled = true;
					},
				}),
			),
	);
	await assert.rejects(
		api.request("posts.list", { params }),
		reason("response_too_large"),
	);
	assert.equal(canceled, true);
});

test("sanitizes interrupted write bodies and performs exactly one attempt", async () => {
	let calls = 0;
	let response;
	const api = client(async () => {
		calls++;
		response = new Response(
			new ReadableStream({
				start(controller) {
					controller.error(new Error("private-provider-token"));
				},
			}),
		);
		return response;
	});
	await assert.rejects(
		api.request("articles.create", { params, body: {} }),
		reason("interrupted_response", true),
	);
	assert.equal(calls, 1);
	assert.equal(response.body.locked, false);
});

test("caller cancellation interrupts a pending response read and releases its reader", async () => {
	const controller = new AbortController();
	let canceled = false;
	let response;
	let ready;
	const received = new Promise((resolve) => {
		ready = resolve;
	});
	const api = client(async () => {
		response = new Response(
			new ReadableStream({
				pull() {
					ready();
				},
				cancel() {
					canceled = true;
				},
			}),
		);
		return response;
	});
	const pending = api.request("posts.list", {
		params,
		signal: controller.signal,
	});
	await received;
	controller.abort("private-caller-reason");
	await assert.rejects(pending, reason("interrupted_response"));
	assert.equal(canceled, true);
	assert.equal(response.body.locked, false);
});

test("invalid UTF-8 and malformed successful JSON produce sanitized protocol errors", async () => {
	for (const body of [new Uint8Array([0xff]), '{"private-provider-token":']) {
		await assert.rejects(
			client(async () => new Response(body)).request("posts.list", { params }),
			reason("invalid_json"),
		);
	}
});

test("validates response limits before making any requests", () => {
	for (const maxResponseBytes of [
		0,
		-1,
		1.5,
		Number.NaN,
		Number.POSITIVE_INFINITY,
		Number.MAX_SAFE_INTEGER + 1,
	]) {
		assert.throws(
			() =>
				client(
					() => {
						throw new Error("Unexpected transport");
					},
					{ maxResponseBytes },
				),
			/maxResponseBytes/,
		);
	}
});

test("article continuation tokens survive URL encoding", async () => {
	const cursor = "articles:workspace:123:abc";
	const api = client(async (input) => {
		assert.equal(new URL(input).searchParams.get("cursor"), cursor);
		return Response.json({ data: [], nextCursor: null });
	});
	const page = await api.request("articles.list", {
		params,
		query: { cursor },
	});
	assert.equal(page.nextCursor, null);
});
