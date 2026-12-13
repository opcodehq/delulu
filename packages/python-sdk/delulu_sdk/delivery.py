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


def delivery_report(
    client: Client, *, workspace_id: str, post_id: str, revision_id: str, target_id: str
) -> DeliveryReport:
    """Check a selected target and match a seven-day report by local and remote IDs."""
    post = client.posts_get(workspace_id=workspace_id, id=post_id)
    target = next((item for item in post["targets"] if item["id"] == target_id), None)
    if (not revision_id or post["id"] != post_id or post.get("selectedRevisionId") != revision_id
            or target is None or target.get("revisionId") != revision_id):
        raise ValueError("The requested revision and target are no longer selected.")
    remote_id = target["platformPostId"]
    if target["status"] != "published" or not remote_id:
        return DeliveryReport(target, None, None)

    report = client.analytics_insights(
        workspace_id=workspace_id, connection_id=target["connectionId"], window_days="7"
    )
    reporting: DeliveryReporting = {
        **report["reporting"], "cachedAt": report["cachedAt"], "stale": report["stale"],
    }
    for item in report["topPosts"]:
        receipt = item["receipt"]
        if (item["id"] == remote_id and receipt is not None
                and receipt["postId"] == post_id and receipt["targetId"] == target_id):
            return DeliveryReport(target, item, reporting)
    return DeliveryReport(target, None, reporting)
