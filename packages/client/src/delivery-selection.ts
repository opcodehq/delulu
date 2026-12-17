import type { PostView } from "@delulu/contracts";
import type { LiveInsights } from "@delulu/core/domain/analytics";

export interface DeliverySelection {
  workspaceId: string;
  postId: string;
  revisionId: string;
  targetId: string;
}

// This module also ships in the dependency-free JavaScript SDK.
export async function readDelivery(
  { workspaceId, postId, revisionId, targetId }: DeliverySelection,
  loadPost: (params: {
    workspaceId: string;
    id: string;
  }) => Promise<typeof PostView.Type>,
  loadReport?: (
    params: { workspaceId: string; connectionId: string },
    days: number
  ) => Promise<LiveInsights>
) {
  if (
    ![workspaceId, postId, revisionId, targetId].every(
      (id) => typeof id === "string" && id.trim()
    )
  ) {
    throw new TypeError(
      "Workspace, post, revision and target IDs are required."
    );
  }
  const post = await loadPost({ workspaceId, id: postId });
  const targets = post.targets.filter((item) => item.id === targetId);
  const target = targets[0];
  if (
    post.workspaceId !== workspaceId ||
    post.id !== postId ||
    post.selectedRevisionId !== revisionId ||
    targets.length !== 1 ||
    target?.revisionId !== revisionId
  ) {
    throw new Error(
      "The requested revision and target are no longer selected."
    );
  }
  if (!loadReport || target.status !== "published" || !target.platformPostId) {
    return { target, metrics: null, reporting: null };
  }
  const { connectionId } = target;
  const report = await loadReport({ workspaceId, connectionId }, 7);
  if (
    !matchesInsightSelection(report, workspaceId, connectionId, 7) ||
    (target.settings?.platform &&
      target.settings.platform !== report.reporting.platform)
  ) {
    throw new Error(
      "The report does not match this workspace, connection, platform or period."
    );
  }
  // A conflicting link on either side makes the entire join ambiguous.
  const candidates = report.topPosts.filter(
    (item) =>
      item.id === target.platformPostId || item.receipt?.targetId === targetId
  );
  const row = candidates[0];
  const metrics =
    candidates.length === 1 &&
    row?.id === target.platformPostId &&
    row.receipt?.targetId === targetId &&
    row.receipt.postId === postId
      ? row
      : null;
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

export function matchesInsightSelection(
  report: LiveInsights,
  workspaceId: string,
  connectionId: string,
  windowDays?: number
) {
  const selection = report.reporting;
  return (
    selection?.workspaceId === workspaceId &&
    selection.connectionId === connectionId &&
    (windowDays === undefined || selection.windowDays === windowDays)
  );
}
