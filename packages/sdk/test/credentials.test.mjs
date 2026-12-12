import assert from "node:assert/strict";
import test from "node:test";
import { createClient } from "../index.js";

const params = { workspaceId: "workspace" };
const secret = "credential-secret-value";
for (const token of [
	`${secret}\ninvalid`,
	`${secret}\rinvalid`,
	`${secret}\ufeff`,
]) {
	test("invalid bearer credentials fail without exposing their value", async () => {
		let dispatched = false;
		const client = createClient({
			baseUrl: "https://fixture.invalid",
			token,
			fetch: async () => {
				dispatched = true;
				throw new Error("Unexpected HTTP");
			},
		});
		await assert.rejects(client.request("posts.list", { params }), (error) => {
			assert.equal(error.message, "Invalid bearer token");
			assert.ok(!String(error.stack).includes(secret));
			assert.equal(error.cause, undefined);
			return true;
		});
		assert.equal(dispatched, false);
	});
}

test("malformed operation headers fail before fetching credentials or dispatching HTTP", async () => {
	let tokenCalls = 0;
	let calls = 0;
	const client = createClient({
		baseUrl: "https://fixture.invalid",
		token: () => {
			tokenCalls++;
			return "ordinary-token";
		},
		fetch: async () => {
			calls++;
			throw new Error("Unexpected HTTP");
		},
	});
	await assert.rejects(
		client.request("posts.list", {
			params,
			headers: { "x-undeclared": `${secret}\ninvalid` },
		}),
		(error) => {
			assert.equal(error.message, "Invalid operation headers");
			assert.ok(!String(error.stack).includes(secret));
			assert.equal(error.cause, undefined);
			return true;
		},
	);
	assert.equal(tokenCalls, 0);
	assert.equal(calls, 0);
});
