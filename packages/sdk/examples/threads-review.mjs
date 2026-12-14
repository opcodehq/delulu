// Run from a project with @delulu/sdk installed. Read a saved submission on stdin.
import { readFileSync } from "node:fs";
import { createClient, DeluluApiError } from "@delulu/sdk";

async function main() {
	const args = process.argv.slice(2);
	if (args.length > 1 || (args.length && args[0] !== "--submit-for-review")) {
		throw new Error("Unknown option");
	}
	const input = JSON.parse(readFileSync(0, "utf8"));
	const {
		workspaceId,
		externalSubmissionId,
		groupId,
		connectionId,
		mediaId,
		text,
		scheduledAt,
	} = input;
	for (const value of [
		workspaceId,
		externalSubmissionId,
		groupId,
		connectionId,
		mediaId,
		text,
		scheduledAt,
	]) {
		if (typeof value !== "string" || !value.trim())
			throw new Error("Missing field");
	}
	if (new Date(scheduledAt).toISOString() !== scheduledAt)
		throw new Error("Use a UTC timestamp");

	const body = {
		externalSubmissionId,
		intent: "schedule",
		submitForReview: true,
		groups: [
			{
				id: groupId,
				isDefault: true,
				segments: [{ text, media: [{ id: mediaId }] }],
			},
		],
		targets: [
			{
				connectionId,
				groupId,
				scheduledAt,
				settings: { platform: "THREADS", values: { replyControl: "everyone" } },
			},
		],
	};
	const params = { workspaceId };
	if (!args.length) {
		console.log(JSON.stringify({ params, body }, null, 2));
		return;
	}

	const { DELULU_API_URL: baseUrl, DELULU_API_KEY: token } = process.env;
	const url = new URL(baseUrl);
	if (
		!token?.trim() ||
		(url.protocol !== "https:" && url.hostname !== "127.0.0.1")
	) {
		throw new Error("Configure a secure API and key");
	}
	const client = createClient({ baseUrl, token });
	const post = await client.request("posts.create", { params, body });
	const [target] = post.targets;
	if (
		!post.id ||
		!post.selectedRevisionId ||
		post.targets.length !== 1 ||
		!target.id ||
		target.connectionId !== connectionId
	) {
		throw new Error("Unexpected submission result");
	}
	console.log(
		JSON.stringify({
			workspaceId,
			postId: post.id,
			revisionId: post.selectedRevisionId,
			targetId: target.id,
			status: post.status,
		}),
	);
}

main().catch((error) => {
	// Never print the submitted text, token, or untrusted server error body.
	console.error(
		error instanceof DeluluApiError
			? `API returned HTTP ${error.status}`
			: "Check the review input, options and API configuration. Verify any attempted write before retrying.",
	);
	process.exitCode = 1;
});
