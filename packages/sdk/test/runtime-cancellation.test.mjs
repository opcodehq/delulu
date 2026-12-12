import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { createClient, DeluluProtocolError } from "../index.js";
import { readResponseBody } from "../transport.js";

const params = { workspaceId: "workspace" };
const baseUrl = "https://fixture.invalid";
const settledByNextTurn = async (promise) => {
	let settled = false;
	promise.then(
		() => {
			settled = true;
		},
		() => {
			settled = true;
		},
	);
	await nextTurn();
	assert.equal(
		settled,
		true,
		"request must settle without waiting for unrelated callback or cleanup work",
	);
};

test("pre-aborted calls invoke neither the credential callback nor HTTP", async () => {
	const controller = new AbortController();
	controller.abort("private-abort-reason");
	let tokens = 0;
	let requests = 0;
	const client = createClient({
		baseUrl,
		token: () => {
			tokens++;
			return "token";
		},
		fetch: async () => {
			requests++;
			return Response.json({ data: [] });
		},
	});
	await assert.rejects(
		client.request("posts.list", { params, signal: controller.signal }),
		(error) => {
			assert.equal(error.name, "AbortError");
			assert.ok(!String(error).includes("private-abort-reason"));
			return true;
		},
	);
	assert.equal(tokens, 0);
	assert.equal(requests, 0);
});

test("aborting a stalled credential callback settles immediately, removes listeners and prevents late HTTP", async () => {
	const controller = new AbortController();
	let count = 0;
	const add = controller.signal.addEventListener.bind(controller.signal);
	const remove = controller.signal.removeEventListener.bind(controller.signal);
	controller.signal.addEventListener = (name, listener, options) => {
		if (name === "abort") count++;
		return add(name, listener, options);
	};
	controller.signal.removeEventListener = (name, listener, options) => {
		if (name === "abort") count--;
		return remove(name, listener, options);
	};
	let finish;
	let started;
	const entered = new Promise((resolve) => {
		started = resolve;
	});
	let requests = 0;
	const client = createClient({
		baseUrl,
		token: () => {
			started();
			return new Promise((resolve) => {
				finish = resolve;
			});
		},
		fetch: async () => {
			requests++;
			return Response.json({ data: [] });
		},
	});
	const pending = client.request("posts.list", {
		params,
		signal: controller.signal,
	});
	const outcome = assert.rejects(
		pending,
		(error) =>
			error.name === "AbortError" &&
			!String(error).includes("private-abort-reason"),
	);
	await entered;
	controller.abort("private-abort-reason");
	await settledByNextTurn(pending);
	await outcome;
	assert.equal(count, 0);
	finish("late-private-token");
	await nextTurn();
	assert.equal(requests, 0);
});

test("credential rejection removes its abort listener and never dispatches HTTP", async () => {
	const controller = new AbortController();
	let count = 0;
	const add = controller.signal.addEventListener.bind(controller.signal);
	const remove = controller.signal.removeEventListener.bind(controller.signal);
	controller.signal.addEventListener = (name, listener, options) => {
		if (name === "abort") count++;
		return add(name, listener, options);
	};
	controller.signal.removeEventListener = (name, listener, options) => {
		if (name === "abort") count--;
		return remove(name, listener, options);
	};
	const expected = new Error("Credential store unavailable");
	const client = createClient({
		baseUrl,
		token: async () => {
			throw expected;
		},
		fetch: async () => {
			assert.fail("HTTP must not run");
		},
	});
	await assert.rejects(
		client.request("posts.list", { params, signal: controller.signal }),
		(error) => error === expected,
	);
	assert.equal(count, 0);
});

test("empty byte chunks and split UTF-8 do not accumulate empty strings", async () => {
	const bytes = new TextEncoder().encode("😺");
	const input = [
		...Array.from({ length: 32 }, () => new Uint8Array()),
		...Array.from(bytes, (byte) => new Uint8Array([byte])),
	];
	const response = {
		body: {
			getReader: () => ({
				read: async () =>
					input.length ? { done: false, value: input.shift() } : { done: true },
				cancel: async () => {},
				releaseLock: () => {},
			}),
		},
	};
	const push = Array.prototype.push;
	let emptyStrings = 0;
	let value;
	try {
		Array.prototype.push = function (...values) {
			emptyStrings += values.filter((v) => v === "").length;
			return push.apply(this, values);
		};
		value = await readResponseBody(response, {
			maxBytes: 4,
			signal: new AbortController().signal,
			abort: () => {
				assert.fail("Valid four-byte value must fit");
			},
		});
	} finally {
		Array.prototype.push = push;
	}
	assert.equal(value, "😺");
	assert.equal(
		emptyStrings,
		0,
		"empty decoder output must not grow the retained chunk array",
	);
});

test("invalid UTF-8 rejects and releases the reader without waiting for producer cancellation", async () => {
	let cancel;
	const cleanup = new Promise((resolve) => {
		cancel = resolve;
	});
	let response;
	let cancellationStarted;
	const canceled = new Promise((resolve) => {
		cancellationStarted = resolve;
	});
	const client = createClient({
		baseUrl,
		token: "token",
		fetch: async () => {
			response = new Response(
				new ReadableStream({
					start(controller) {
						controller.enqueue(new Uint8Array([0xff]));
					},
					cancel() {
						cancellationStarted();
						return cleanup;
					},
				}),
			);
			return response;
		},
	});
	const pending = client.request("posts.list", { params });
	const outcome = assert.rejects(
		pending,
		(error) =>
			error instanceof DeluluProtocolError && error.reason === "invalid_json",
	);
	await canceled;
	try {
		await settledByNextTurn(pending);
		await outcome;
		assert.equal(response.body.locked, false);
	} finally {
		cancel();
		await outcome;
	}
});
