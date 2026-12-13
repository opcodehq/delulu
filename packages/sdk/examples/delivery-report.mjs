// Pass a client scoped to posts:read and stats:read. Save the revision and
// target IDs when scheduling so a replacement cannot inherit an old receipt.
export async function deliveryReport(
	client,
	{ workspaceId, postId, revisionId, targetId },
) {
	const post = await client.request("posts.get", {
		params: { workspaceId, id: postId },
	});
	const target = post.targets.find((item) => item.id === targetId);
	if (
		!target ||
		post.selectedRevisionId !== revisionId ||
		target.revisionId !== revisionId
	) {
		throw new Error(
			"The requested revision and target are no longer selected.",
		);
	}
	if (target.status !== "published" || !target.platformPostId) {
		return { target, metrics: null, reporting: null };
	}
	const report = await client.request("analytics.insights", {
		params: { workspaceId, connectionId: target.connectionId },
		query: { windowDays: "7" },
	});
	const metrics =
		report.topPosts.find(
			(item) =>
				item.id === target.platformPostId &&
				item.receipt?.postId === postId &&
				item.receipt.targetId === targetId,
		) ?? null;
	return {
		target,
		metrics,
		reporting: {
			...report.reporting,
			stale: report.stale,
			cachedAt: report.cachedAt,
		},
	};
}
