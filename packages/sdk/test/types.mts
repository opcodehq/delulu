import { createClient, type Operations } from "../index.js";

const client = createClient({
	baseUrl: "https://example.test",
	token: () => "key",
});
export const posts: Promise<Operations["posts.list"]["output"]> =
	client.request("posts.list", {
		params: { workspaceId: "workspace" },
		query: { limit: "10" },
	});
client.request("articles.create", {
	params: { workspaceId: "workspace" },
	body: {
		content: { title: "An update", document: { version: 1, blocks: [] } },
		idempotencyKey: "12345678-1234-4234-8234-123456789abc",
	},
});
// @ts-expect-error Workspace path parameters are required.
client.request("posts.list");
// @ts-expect-error Internal runtime operations are not public SDK operations.
client.request("agentComputer.execute", { body: {} });
client.request("posts.list", {
	params: { workspaceId: "workspace" },
	// @ts-expect-error Only declared query parameters are accepted.
	query: { unsupported: "value" },
});
client.request("posts.list", {
	params: { workspaceId: "workspace" },
	// @ts-expect-error Operation headers cannot replace the bearer credential.
	headers: { Authorization: "replacement" },
});
