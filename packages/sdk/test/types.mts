import {
	createClient,
	deliveryReport,
	getDeliveryTarget,
	iterateWorkspacePosts,
	listWorkspaceAccounts,
	type Operations,
	operations,
	uploadMedia,
	verifyCompletionWebhook,
} from "../index.js";

const client = createClient({
	baseUrl: "https://example.test",
	token: () => "key",
});
const selection = {
	workspaceId: "ws",
	postId: "p",
	revisionId: "rev",
	targetId: "t",
	signal: new AbortController().signal,
};
export const target: Promise<
	Operations["posts.get"]["output"]["targets"][number]
> = getDeliveryTarget(client, selection);
export const report = deliveryReport(client, selection).then(
	({ metrics, reporting }) => ({
		post: metrics?.receipt?.postId,
		stale: reporting?.stale,
		platform: reporting?.platform,
	}),
);
// @ts-expect-error A target alone cannot select an approved revision.
getDeliveryTarget(client, { workspaceId: "ws", postId: "p", targetId: "t" });

export const accounts: Promise<
	Operations["connections.list"]["output"]["data"]
> = listWorkspaceAccounts(client, {
	workspaceId: "ws",
	authorizationId: "attempt",
	signal: new AbortController().signal,
});
export const uploaded: Promise<Operations["media.complete"]["output"][number]> =
	uploadMedia(client, {
		workspaceId: "ws",
		filename: "file.png",
		file: new Blob(["image"], { type: "image/png" }),
		storageOrigin: "https://storage.test",
	});

export const linkedInMention: Operations["posts.create"]["input"]["body"]["targets"][number]["settings"] =
	{
		platform: "LINKEDIN",
		values: {
			visibility: "PUBLIC",
			mentions: [{ start: 0, name: "Jane", urn: "urn:li:person:Jane123" }],
		},
	};

export const linkedInReshare: Operations["posts.create"]["input"]["body"]["targets"][number]["settings"] =
	{
		platform: "LINKEDIN",
		values: { visibility: "LOGGED_IN", reshareOf: "urn:li:share:42" },
	};

export const linkedInPoll: Operations["posts.create"]["input"]["body"]["targets"][number]["settings"] =
	{
		platform: "LINKEDIN",
		values: {
			visibility: "PUBLIC",
			poll: {
				question: "Which day?",
				options: ["Monday", "Tuesday"],
				duration: "THREE_DAYS",
			},
		},
	};

export const linkedInArticle: Operations["posts.create"]["input"]["body"]["targets"][number]["settings"] =
	{
		platform: "LINKEDIN",
		values: {
			visibility: "CONNECTIONS",
			card: {
				uri: "https://example.test/news",
				title: "Release",
				description: "Summary",
			},
		},
	};

export const postStream: AsyncIterable<
	Operations["posts.list"]["output"]["data"][number]
> = iterateWorkspacePosts(client, {
	workspaceId: "ws",
	pageSize: 10,
	status: "failed",
	signal: selection.signal,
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
client.request("cmsConnections.destinationChoices", {
	params: { workspaceId: "workspace", id: "wix" },
	query: { wixTerms: "categories", offset: "50" },
});
export const wixOptions: Operations["articles.publish"]["input"]["body"]["options"] =
	{
		provider: "wix",
		status: "draft",
		categoryIds: ["713b0221-bbd2-4b1d-b881-8ef70d2afed0"],
		tagIds: ["ee1b1df3-14e3-4ae1-9e55-3f7cb93b5f1b"],
	};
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

verifyCompletionWebhook({
	body: new Uint8Array(),
	headers: new Headers(),
	secret: "fixture",
	workspaceId: "ws",
	analytics: true,
}).then((event) => {
	if (event.type === "post.completed") return event.data.revisionId;
	return event.data.connectionId;
});

export function receiveCompletion(request: Request) {
	if (!request.body) throw new Error("Missing request body");
	return verifyCompletionWebhook({
		body: request.body,
		headers: request.headers,
		secret: "fixture",
		workspaceId: "ws",
		signal: request.signal,
	});
}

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
