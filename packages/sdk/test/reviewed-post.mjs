// This consumer runs outside the repository with the installed public SDK.
// The integration harness creates a fresh workspace and injects a synthetic provider response.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { createClient, DeluluApiError } from "@delulu/sdk";

import { deliveryReport } from "./delivery-report.mjs";

const { ORIGIN: baseUrl, KEY: token, WORKSPACE: workspaceId } = process.env;
assert.equal(new URL(baseUrl).hostname, "127.0.0.1");
const client = createClient({ baseUrl, token });
const params = { workspaceId };
const status = (expected) => (error) =>
	error instanceof DeluluApiError && error.status === expected;

async function submit() {
	const accounts = await client.request("connections.list", { params });
	assert.equal(accounts.total, 1);
	const [account] = accounts.data;
	assert.equal(account.platform, "THREADS");
	const groupId = "post_group_" + randomBytes(9).toString("base64url");
	const scheduledAt = new Date(Date.now() + 3600000).toISOString();
	const body = {
		externalSubmissionId: randomUUID(),
		intent: "schedule",
		submitForReview: true,
		groups: [
			{
				id: groupId,
				isDefault: true,
				segments: [{ text: "Release notes", media: [] }],
			},
		],
		targets: [
			{
				connectionId: account.id,
				groupId,
				scheduledAt,
				settings: { platform: "THREADS", values: { replyControl: "everyone" } },
			},
		],
	};
	const create = () => client.request("posts.create", { params, body });
	const post = await create();
	assert.equal(post.status, "pending_review");
	assert.ok(post.selectedRevisionId);
	const replay = await create();
	assert.equal(replay.id, post.id);
	assert.equal(replay.selectedRevisionId, post.selectedRevisionId);
	await assert.rejects(
		client.request("posts.create", {
			params,
			body: { ...body, submitForReview: false },
		}),
		status(409),
	);
	await assert.rejects(
		client.request("reviews.act", {
			params: { workspaceId, postId: post.id },
			body: { action: "approve", expectedRevisionId: post.selectedRevisionId },
		}),
		status(403),
	);
	return {
		postId: post.id,
		revisionId: post.selectedRevisionId,
		scheduledAt,
		targetId: post.targets[0].id,
		connectionId: account.id,
	};
}

async function approve({ postId, revisionId, scheduledAt, targetId }) {
	const reviewParams = { workspaceId, postId };
	const review = await client.request("reviews.getForPost", {
		params: reviewParams,
	});
	assert.equal(review.status, "pending");
	assert.equal(review.revisionId, revisionId);
	const resolve = (expectedRevisionId) =>
		client.request("reviews.act", {
			params: reviewParams,
			body: { action: "approve", expectedRevisionId },
		});
	await assert.rejects(resolve("stale"), status(409));
	const approved = await resolve(revisionId);
	assert.equal(approved.status, "approved");
	const result = await client.request("posts.get", {
		params: { workspaceId, id: postId },
	});
	assert.equal(result.status, "scheduled");
	assert.equal(result.selectedRevisionId, revisionId);
	assert.equal(result.targets.length, 1);
	assert.equal(result.targets[0].id, targetId);
	assert.equal(result.targets[0].scheduledAt, scheduledAt);
	assert.equal(result.targets[0].platformPostId, null);
	const ids = { workspaceId, postId, revisionId, targetId };
	const pending = await deliveryReport(client, ids);
	assert.equal(pending.metrics, null);
	assert.equal(pending.reporting, null);
	await assert.rejects(
		deliveryReport(client, { ...ids, revisionId: "replaced" }),
		/no longer selected/,
	);
	await assert.rejects(
		client.request("analytics.operational", { params }),
		status(403),
	);
	return { status: result.status, postId };
}

async function receipt({ postId, revisionId, targetId, connectionId }) {
	const post = await client.request("posts.get", {
		params: { workspaceId, id: postId },
	});
	assert.equal(post.status, "published");
	assert.equal(post.selectedRevisionId, revisionId);
	assert.equal(post.targets.length, 1);
	const [target] = post.targets;
	assert.equal(target.id, targetId);
	assert.equal(target.connectionId, connectionId);
	assert.equal(target.revisionId, revisionId);
	assert.equal(target.status, "published");
	assert.equal(target.attempts, 1);
	assert.ok(target.platformPostId);
	assert.equal(
		target.platformPostUrl,
		"https://threads.example.test/post/" + targetId,
	);
	assert.ok(Number.isFinite(Date.parse(target.postedAt)));
	const stats = await client.request("analytics.operational", { params });
	assert.equal(stats.workspaceId, workspaceId);
	assert.equal(stats.counts.totalPosts, 1);
	assert.equal(stats.counts.published, 1);
	assert.equal(stats.counts.scheduled, 0);
	assert.equal(stats.counts.pendingReview, 0);
	const load = () =>
		deliveryReport(client, { workspaceId, postId, revisionId, targetId });
	const { metrics: media, reporting } = await load();
	assert.equal(reporting.platform, "THREADS");
	assert.equal(reporting.stale, false);
	assert.ok(media);
	assert.equal(media.id, target.platformPostId);
	assert.deepEqual(media.receipt, { postId, targetId });
	assert.equal(media.impressions, 37);
	assert.equal(media.reach, null);
	assert.equal(media.engagements, 0);
	assert.deepEqual((await load()).metrics, media);
	return { postId, status: post.status, remoteId: media.id };
}

const actions = { submit, approve, receipt };
const result = await actions[process.argv[2]](
	process.env.SUBMISSION && JSON.parse(process.env.SUBMISSION),
);
process.stdout.write(JSON.stringify(result));
