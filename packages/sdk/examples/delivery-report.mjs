// Save the revision and target IDs when scheduling. Reading the target only
// requires posts:read and does not depend on provider reporting access.
export async function getDeliveryTarget(
	client,
	{ workspaceId, postId, revisionId, targetId, signal },
) {
	if (
		![workspaceId, postId, revisionId, targetId].every(
			(id) => typeof id === "string" && id.trim(),
		)
	) {
		throw new TypeError(
			"Workspace, post, revision and target IDs are required.",
		);
	}
	const post = await client.request("posts.get", {
		params: { workspaceId, id: postId },
		signal,
	});
	const matches = post.targets.filter((item) => item.id === targetId);
	if (
		post.workspaceId !== workspaceId ||
		post.id !== postId ||
		post.selectedRevisionId !== revisionId ||
		matches.length !== 1 ||
		matches[0].revisionId !== revisionId
	) {
		throw new Error(
			"The requested revision and target are no longer selected.",
		);
	}
	return matches[0];
}

export async function deliveryReport(client, ids) {
	const { workspaceId, postId, targetId, signal } = ids;
	const target = await getDeliveryTarget(client, ids);
	if (target.status !== "published" || !target.platformPostId) {
		return { target, metrics: null, reporting: null };
	}
	const report = await client.request("analytics.insights", {
		params: { workspaceId, connectionId: target.connectionId },
		query: { windowDays: "7" },
		signal,
	});
	const { reporting } = report;
	if (
		reporting?.workspaceId !== workspaceId ||
		reporting.connectionId !== target.connectionId ||
		reporting.windowDays !== 7
	) {
		throw new Error(
			"The report does not match this workspace, connection or period.",
		);
	}
	const matches = report.topPosts.filter(
		(item) =>
			item.id === target.platformPostId &&
			item.receipt?.postId === postId &&
			item.receipt.targetId === targetId,
	);
	return {
		target,
		metrics: matches.length === 1 ? matches[0] : null,
		reporting: {
			...report.reporting,
			stale: report.stale,
			cachedAt: report.cachedAt,
		},
	};
}
