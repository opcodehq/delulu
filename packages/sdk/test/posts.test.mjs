import assert from "node:assert/strict";
import test from "node:test";
import { iterateWorkspacePosts } from "../index.js";

const options = { workspaceId: "ws", status: "published, failed", pageSize: 2 };
const post = { id: "p", workspaceId: "ws", status: "published" };
const first = { offset: 0, total: 2, data: [post] };
const second = {
	offset: 1,
	total: 2,
	data: [{ ...post, id: "q", status: "failed" }],
};
test("streams short post pages with the same filter and stops on cancellation", async () => {
	const controller = new AbortController();
	const pages = [first, second];
	const client = {
		async request(op, { params, query, signal }) {
			assert.equal(op, "posts.list");
			assert.deepEqual(params, { workspaceId: "ws" });
			assert.deepEqual(query, {
				limit: "2",
				offset: String(2 - pages.length),
				status: "published, failed",
			});
			assert.equal(signal, controller.signal);
			return pages.shift();
		},
	};
	const read = () =>
		iterateWorkspacePosts(client, { ...options, signal: controller.signal });
	const iterator = read();
	assert.equal(pages.length, 2);
	assert.equal((await iterator.next()).value, post);
	assert.equal(pages.length, 1);
	assert.equal((await iterator.next()).value.id, "q");
	assert.ok((await iterator.next()).done);
	pages.push(first, second);
	const cancelled = read();
	await cancelled.next();
	controller.abort("private-cancellation-reason");
	await assert.rejects(cancelled.next(), { name: "AbortError" });
	assert.equal(pages.length, 1);
});
test("rejects inconsistent post pages before yielding any of their rows", async () => {
	for (const patch of [
		{ offset: 1 },
		{ total: 3, data: [] },
		{ data: [post, post] },
		{ data: [post, { ...post, id: "q", workspaceId: "foreign" }] },
		{ data: [post, { ...post, id: "q", status: "draft" }] },
		{ total: 0 },
	]) {
		const client = { request: async () => ({ ...first, ...patch }) };
		await assert.rejects(
			iterateWorkspacePosts(client, options).next(),
			/pagination/,
		);
	}
	for (const pageSize of [0, 101, 1.5])
		await assert.rejects(
			iterateWorkspacePosts({}, { ...options, pageSize }).next(),
			RangeError,
		);
});

test("halts a listing if a later page repeats an ID or changes the total", async () => {
	for (const invalid of [
		{ ...second, total: 3 },
		{ ...second, data: [post] },
	]) {
		const pages = [first, invalid];
		const iterator = iterateWorkspacePosts(
			{ request: async () => pages.shift() },
			options,
		);
		assert.equal((await iterator.next()).value.id, "p");
		await assert.rejects(iterator.next(), /pagination/);
	}
});
