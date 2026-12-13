import assert from "node:assert/strict";
import test from "node:test";
import { createClient, listWorkspaceAccounts } from "../index.js";

const options = { workspaceId: "ws", authorizationId: "attempt" };
const account = { id: "one", authorizationId: "attempt" };
const first = { offset: 0, total: 2, data: [account] };
const second = { offset: 1, total: 2, data: [{ ...account, id: "two" }] };

test("keeps the authorization filter and advances by actual page length", async () => {
	const pages = [first, second];
	const client = createClient({
		baseUrl: "https://api.example.test",
		token: "key",
		fetch: async (url) => {
			const { pathname, searchParams } = new URL(url);
			assert.equal(pathname, "/v1/workspaces/ws/connections");
			assert.equal(searchParams.get("authorizationId"), "attempt");
			assert.equal(searchParams.get("limit"), "100");
			assert.equal(searchParams.get("offset"), String(2 - pages.length));
			return Response.json(pages.shift());
		},
	});
	assert.deepEqual(await listWorkspaceAccounts(client, options), [
		...first.data,
		...second.data,
	]);
});

test("never returns a partial list and starts a retry at zero", async () => {
	for (const malformed of [
		{ ...second, total: 3 },
		{ ...second, offset: 0 },
		{ ...second, data: [] },
		{ ...second, data: [account] },
		{ ...second, data: [{ id: "two" }] },
		{ ...second, data: [null] },
		{ ...second, data: [{ ...account, id: "" }] },
		{ ...second, total: 1.5 },
	]) {
		const pages = [first, malformed, { offset: 0, total: 0, data: [] }];
		const client = { request: async () => pages.shift() };
		await assert.rejects(listWorkspaceAccounts(client, options), /pagination/);
		assert.deepEqual(await listWorkspaceAccounts(client, options), []);
	}
});

test("cancelling after the first page prevents the second HTTP call", async () => {
	const controller = new AbortController();
	let calls = 0;
	const sdk = createClient({
		baseUrl: "https://api.example.test",
		token: "key",
		fetch: async () => {
			calls++;
			return Response.json(first);
		},
	});
	const client = {
		request: async (...args) => {
			const page = await sdk.request(...args);
			controller.abort();
			return page;
		},
	};
	await assert.rejects(
		listWorkspaceAccounts(client, { ...options, signal: controller.signal }),
		{ name: "AbortError" },
	);
	assert.equal(calls, 1);
});
