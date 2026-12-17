// This consumer runs outside the repository with the installed public SDK.
// The integration harness creates a fresh workspace and injects a synthetic provider response.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import {
	createClient,
	DeluluApiError,
	DeluluProtocolError,
	deliveryReport,
	getDeliveryTarget,
	iterateWorkspacePosts,
	listWorkspaceAccounts,
	uploadMedia,
} from "@delulu/sdk";

const { ORIGIN: baseUrl, KEY: token, WORKSPACE: workspaceId } = process.env;
assert.equal(new URL(baseUrl).hostname, "127.0.0.1");
const client = createClient({ baseUrl, token });
const params = { workspaceId };
const status = (expected) => (error) =>
	error instanceof DeluluApiError && error.status === expected;

async function upload(interrupted) {
	let reserved;
	const upload = uploadMedia(client, {
		workspaceId,
		storageOrigin: baseUrl,
		filename: "release.png",
		altText: "Release icon",
		file: new Blob([Buffer.from(process.env.PNG, "base64")], {
			type: "image/png",
		}),
		onReserved: (id) => {
			reserved = id;
		},
	});
	if (interrupted) {
		await assert.rejects(
			upload,
			(error) =>
				error instanceof DeluluProtocolError &&
				error.reason === "invalid_json" &&
				error.mayHaveSucceeded,
		);
		assert.ok(reserved);
		const media = await client.request("media.get", {
			params: { workspaceId, id: reserved },
		});
		assert.equal(media.id, reserved);
		return { mediaId: media.id, status: media.status };
	}
	const image = await upload;
	assert.equal(image.id, reserved);
	return image;
}

async function submit() {
	const accounts = await listWorkspaceAccounts(client, { workspaceId });
	assert.equal(accounts.length, 101);
	const matches = accounts.filter((item) => item.platform === "THREADS");
	assert.equal(matches.length, 1);
	const [account] = matches;
	assert.equal(account.id, accounts[100].id);
	const image = await upload(false);
	const groupId = "post_group_" + randomBytes(9).toString("base64url");
	const scheduledAt = new Date(Date.now() + 3600000).toISOString();
	const input = JSON.stringify({
		workspaceId,
		groupId,
		connectionId: account.id,
		mediaId: image.id,
		externalSubmissionId: randomUUID(),
		scheduledAt,
		text: "Release notes",
	});
	const example = (...args) =>
		JSON.parse(
			execFileSync(process.execPath, ["threads-review.mjs", ...args], {
				input,
				encoding: "utf8",
				env: { DELULU_API_URL: baseUrl, DELULU_API_KEY: token },
			}),
		);
	const { body } = example();
	const selection = example("--submit-for-review");
	assert.equal(selection.status, "pending_review");
	const post = await client.request("posts.create", { params, body });
	assert.equal(post.status, "pending_review");
	assert.ok(post.selectedRevisionId);
	assert.deepEqual(selection, {
		workspaceId,
		postId: post.id,
		revisionId: post.selectedRevisionId,
		targetId: post.targets[0].id,
		status: post.status,
	});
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
		mediaId: image.id,
		postId: post.id,
		revisionId: post.selectedRevisionId,
		scheduledAt,
		targetId: post.targets[0].id,
		connectionId: account.id,
	};
}

async function approve({ mediaId, postId, revisionId, scheduledAt, targetId }) {
	const reviewParams = { workspaceId, postId };
	const review = await client.request("reviews.getForPost", {
		params: reviewParams,
	});
	assert.equal(review.status, "pending");
	assert.equal(review.revisionId, revisionId);
	const preview = await client.request("posts.get", {
		params: { workspaceId, id: postId },
	});
	assert.equal(preview.selectedGroups[0].segments[0].media[0].id, mediaId);
	await assert.rejects(
		client.request("media.uploads", {
			params,
			body: [
				{ filename: "denied.png", contentType: "image/png", sizeBytes: 1 },
			],
		}),
		status(403),
	);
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

async function target({ postId, revisionId, targetId }) {
	const ids = { workspaceId, postId, revisionId, targetId };
	const listed = [];
	for await (const post of iterateWorkspacePosts(client, {
		workspaceId,
		status: "published",
		pageSize: 1,
	})) {
		listed.push(post.id);
	}
	assert.deepEqual(listed, [postId]);
	const result = await getDeliveryTarget(client, ids);
	await assert.rejects(deliveryReport(client, ids), status(403));
	return {
		status: result.status,
		targetId: result.id,
		remoteId: result.platformPostId,
	};
}

async function hostedDelivery(
	{ postId, revisionId, targetId, connectionId },
	revoked,
) {
	const call = (args) =>
		fetch(new URL("/mcp", baseUrl), {
			method: "POST",
			headers: {
				authorization: "Bearer " + token,
				accept: "application/json, text/event-stream",
				"content-type": "application/json",
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "tools/call",
				params: {
					name: "get_delivery",
					arguments: {
						postId,
						revisionId,
						targetId,
						includeMetrics: true,
						...args,
					},
				},
			}),
		});
	if (revoked) {
		const denied = await call({});
		assert.equal(denied.status, 401);
		await denied.body?.cancel();
		return { revoked: true };
	}
	const read = async (args) => {
		const response = await call(args);
		assert.equal(response.status, 200);
		const line = (await response.text())
			.split("\n")
			.find((value) => value.startsWith("data: "));
		assert.ok(line);
		const message = JSON.parse(line.slice(6));
		assert.equal(message.id, 1);
		return message.result;
	};
	const foreign = await read({ workspaceId: workspaceId + "_other" });
	assert.equal(foreign.isError, true);
	const result = await read({});
	assert.ok(!result.isError);
	const { target, metrics, reporting } = JSON.parse(result.content[0].text);
	assert.equal(target.id, targetId);
	assert.equal(target.revisionId, revisionId);
	assert.equal(target.connectionId, connectionId);
	assert.equal(target.status, "published");
	assert.equal(metrics.id, target.platformPostId);
	assert.deepEqual(metrics.receipt, { postId, targetId });
	assert.equal(metrics.impressions, 37);
	assert.equal(metrics.engagements, 0);
	assert.equal(metrics.reach, null);
	assert.equal(reporting.workspaceId, workspaceId);
	assert.equal(reporting.connectionId, connectionId);
	assert.equal(reporting.windowDays, 7);
	return { targetId, remoteId: target.platformPostId };
}

const actions = {
	hosted: (selection) => hostedDelivery(selection, false),
	revoked: (selection) => hostedDelivery(selection, true),
	recover: () => upload(true),
	submit,
	approve,
	target,
	receipt,
};
const result = await actions[process.argv[2]](
	process.env.SUBMISSION && JSON.parse(process.env.SUBMISSION),
);
process.stdout.write(JSON.stringify(result));
