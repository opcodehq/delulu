import assert from "node:assert/strict";
import test from "node:test";
import { deliveryReport, getDeliveryTarget } from "../index.js";

const ids = {
	workspaceId: "workspace",
	postId: "post",
	revisionId: "revision",
	targetId: "target",
};
const target = {
	id: ids.targetId,
	revisionId: ids.revisionId,
	status: "published",
	settings: { platform: "THREADS", values: {} },
	connectionId: "account",
	platformPostId: "remote",
};
const post = {
	id: ids.postId,
	workspaceId: ids.workspaceId,
	selectedRevisionId: ids.revisionId,
	targets: [target],
};
const reporting = {
	workspaceId: "workspace",
	connectionId: "account",
	windowDays: 7,
	platform: "THREADS",
};
const metric = {
	id: "remote",
	receipt: { postId: "post", targetId: "target" },
};

test("reads only the saved delivery without stats access", async () => {
	const signal = new AbortController().signal;
	const calls = [];
	const client = {
		request: async (op, input) => {
			calls.push(op);
			assert.equal(input.signal, signal);
			if (op === "posts.get") return post;
			throw new Error("stats denied");
		},
	};
	assert.deepEqual(await getDeliveryTarget(client, { ...ids, signal }), target);
	assert.deepEqual(calls, ["posts.get"]);
	await assert.rejects(
		deliveryReport(client, { ...ids, signal }),
		/stats denied/,
	);
	assert.deepEqual(calls, ["posts.get", "posts.get", "analytics.insights"]);
});

test("rejects missing IDs and mismatched or ambiguous targets before requesting insights", async () => {
	for (const key of Object.keys(ids)) {
		await assert.rejects(deliveryReport({}, { ...ids, [key]: "" }), /required/);
	}
	for (const changes of [
		{ id: "wrong" },
		{ workspaceId: "wrong" },
		{ selectedRevisionId: "wrong" },
		{ targets: [] },
		{ targets: [target, target] },
		{ targets: [{ ...target, revisionId: "wrong" }] },
	]) {
		const client = {
			request: async (op) => {
				assert.equal(op, "posts.get");
				return { ...post, ...changes };
			},
		};
		await assert.rejects(deliveryReport(client, ids), /no longer selected/);
	}
});

for (const [name, topPosts] of Object.entries({
	empty: [],
	ambiguous: [metric, metric],
	conflictingRemote: [metric, { ...metric, receipt: null }],
	conflictingLocal: [metric, { ...metric, id: "other" }],
	unlinked: [{ id: "remote", receipt: null }],
	differentPost: [
		{ id: "remote", receipt: { postId: "other", targetId: "target" } },
	],
	differentTarget: [
		{ id: "remote", receipt: { postId: "post", targetId: "other" } },
	],
	differentRemote: [
		{ id: "other", receipt: { postId: "post", targetId: "target" } },
	],
})) {
	test(
		"keeps the receipt without borrowing metrics when the report is " + name,
		async () => {
			const client = {
				async request(operation, input) {
					if (operation === "posts.get") {
						return post;
					}
					assert.equal(operation, "analytics.insights");
					assert.deepEqual(input.params, {
						workspaceId: ids.workspaceId,
						connectionId: target.connectionId,
					});
					return {
						topPosts,
						reporting,
						stale: true,
						cachedAt: "2026-12-10T12:00:00Z",
					};
				},
			};
			const result = await deliveryReport(client, ids);
			assert.deepEqual(result.target, target);
			assert.equal(result.metrics, null);
			assert.equal(result.reporting.stale, true);
		},
	);
}

test("rejects a matching receipt in the wrong account, platform or period", async () => {
	for (const patch of [
		{ workspaceId: "other" },
		{ connectionId: "other" },
		{ windowDays: 30 },
		{ platform: "FACEBOOK" },
	]) {
		const client = {
			request: async (op) =>
				op === "posts.get"
					? post
					: { reporting: { ...reporting, ...patch }, topPosts: [metric] },
		};
		await assert.rejects(deliveryReport(client, ids), /report/i);
	}
});
