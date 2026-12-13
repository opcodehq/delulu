import assert from "node:assert/strict";
import test from "node:test";
import { deliveryReport } from "../examples/delivery-report.mjs";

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
	connectionId: "account",
	platformPostId: "remote",
};
for (const [name, topPosts] of Object.entries({
	empty: [],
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
						return { selectedRevisionId: ids.revisionId, targets: [target] };
					}
					assert.equal(operation, "analytics.insights");
					assert.deepEqual(input.params, {
						workspaceId: ids.workspaceId,
						connectionId: target.connectionId,
					});
					return {
						topPosts,
						reporting: { platform: "THREADS" },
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
