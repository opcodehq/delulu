import {
	createClient,
	type Operations,
	operations,
	uploadMedia,
} from "../index.js";

const client = createClient({
	baseUrl: "https://example.test",
	token: () => "key",
});
export const uploaded: Promise<Operations["media.complete"]["output"][number]> =
	uploadMedia(client, {
		workspaceId: "ws",
		filename: "file.png",
		file: new Blob(["image"], { type: "image/png" }),
		storageOrigin: "https://storage.test",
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
export const wordpressOptions: Operations["articles.publish"]["input"]["body"]["options"] =
	{
		status: "publish",
		authorId: 37,
		featuredMediaId: 82,
		categories: [3],
		tags: [7],
	};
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

export function inspectAutomationRun(
	run: Operations["automations.runs"]["output"]["data"][number],
) {
	const input: unknown = run.input.customerField;
	const output: unknown = run.output.resultField;
	return { input, output };
}
// @ts-expect-error Open JSON objects are not primitive values.
export const invalidRunInput: Operations["automations.runs"]["output"]["data"][number]["input"] = 42;
// @ts-expect-error Published route metadata is immutable.
operations["posts.list"].path = "/another-path";
// @ts-expect-error Published method metadata is immutable.
operations["posts.list"].method = "DELETE";
// @ts-expect-error Published auth metadata is immutable.
operations["posts.list"].authenticated = false;
// @ts-expect-error Parameter containers are immutable.
operations["posts.list"].pathParams.push("other");
// @ts-expect-error Success response metadata is immutable.
operations["posts.list"].successResponses["200"] = "empty";

type Upload = Operations["media.uploads"]["input"]["body"][number];
const file = { filename: "photo.png", contentType: "image/png" };
export const sized: Upload = { ...file, sizeBytes: 42 };
// @ts-expect-error Direct uploads require a byte count.
export const unsized: Upload = file;
// @ts-expect-error Byte counts must be numeric.
export const nonnumeric: Upload = { ...file, sizeBytes: "Infinity" };

type Insights = Operations["analytics.insights"]["output"];
export const endExclusive: Insights["reporting"]["endExclusive"] = true;
export const reportingZone: Insights["reporting"]["timeZone"] =
	"America/Los_Angeles";
export const unavailableReach: Insights["current"]["totals"]["reach"] = null;
export const unavailableChange: Insights["percentageChange"]["reach"] = null;
export const missingMetrics: Insights["current"]["missing"] = {
	reach: "unique_reach_unavailable",
};
export const linkedPost: Insights["topPosts"][number]["receipt"] = {
	postId: "post_1",
	targetId: "target_1",
};

export async function nextArticles() {
	const params = { workspaceId: "workspace" };
	const { nextCursor } = await client.request("articles.list", { params });
	if (nextCursor) {
		return client.request("articles.list", {
			params,
			query: { cursor: nextCursor },
		});
	}
}

export const scheduledChannel: Promise<
	Operations["channelMessages.send"]["output"]
> = client.request("channelMessages.send", {
	params: { workspaceId: "workspace", id: "message" },
	body: {
		expectedVersion: 1,
		destinationIds: ["destination"],
		options: { silent: true },
		idempotencyKey: "send-001",
		scheduledAt: "2030-01-01T12:00:00Z",
	},
});
client.request("channelMessages.resolve", {
	params: { workspaceId: "workspace", id: "message", deliveryId: "delivery" },
	// @ts-expect-error a confirmed delivery must include its remote message ID
	body: { outcome: "sent" },
});
