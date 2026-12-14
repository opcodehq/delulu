"""Read one selected delivery with its matching provider metrics."""

from dataclasses import dataclass

from ._operations import (
    AnalyticsInsightsResponseReporting,
    AnalyticsInsightsResponseTopPostsItem,
    Client,
    PostsListResponseDataItemTargetsItem,
)


class DeliveryReporting(AnalyticsInsightsResponseReporting):
    cachedAt: str
    stale: bool


@dataclass(frozen=True)
class DeliveryReport:
    target: PostsListResponseDataItemTargetsItem
    metrics: AnalyticsInsightsResponseTopPostsItem | None
    reporting: DeliveryReporting | None


def get_delivery_target(
    client: Client, *, workspace_id: str, post_id: str, revision_id: str, target_id: str
) -> PostsListResponseDataItemTargetsItem:
    """Read one selected delivery with posts:read alone."""
    if not all(isinstance(item, str) and item.strip()
               for item in (workspace_id, post_id, revision_id, target_id)):
        raise ValueError("Workspace, post, revision and target IDs are required.")
    post = client.posts_get(workspace_id=workspace_id, id=post_id)
    matches = [item for item in post["targets"] if item["id"] == target_id]
    if (post["workspaceId"] != workspace_id or post["id"] != post_id
            or post.get("selectedRevisionId") != revision_id or len(matches) != 1
            or matches[0].get("revisionId") != revision_id):
        raise ValueError("The requested revision and target are no longer selected.")
    return matches[0]


def delivery_report(
    client: Client, *, workspace_id: str, post_id: str, revision_id: str, target_id: str
) -> DeliveryReport:
    """Check a selected target and match a seven-day report by local and remote IDs."""
    target = get_delivery_target(client, workspace_id=workspace_id, post_id=post_id,
                                 revision_id=revision_id, target_id=target_id)
    remote_id = target["platformPostId"]
    if target["status"] != "published" or not remote_id:
        return DeliveryReport(target, None, None)

    report = client.analytics_insights(
        workspace_id=workspace_id, connection_id=target["connectionId"], window_days="7"
    )
    selection = report["reporting"]
    platform = target.get("settings", {}).get("platform")
    if ((platform and selection.get("platform") != platform)
            or selection.get("workspaceId") != workspace_id
            or selection.get("connectionId") != target["connectionId"]
            or selection.get("windowDays") != 7):
        raise ValueError("The report does not match this workspace, connection or period.")
    reporting: DeliveryReporting = {
        **report["reporting"], "cachedAt": report["cachedAt"], "stale": report["stale"],
    }
    candidates = [
        item for item in report["topPosts"]
        if item["id"] == remote_id or (item["receipt"] and item["receipt"]["targetId"] == target_id)
    ]
    if len(candidates) == 1:
        item = candidates[0]
        receipt = item["receipt"]
        if (item["id"] == remote_id and receipt is not None
                and receipt["postId"] == post_id and receipt["targetId"] == target_id):
            return DeliveryReport(target, item, reporting)
    return DeliveryReport(target, None, reporting)
