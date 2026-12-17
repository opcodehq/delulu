import unittest
from unittest.mock import Mock

from delulu_sdk import Client, delivery_report, get_delivery_target


class DeliveryTests(unittest.TestCase):
    def setUp(self):
        self.client = Mock(spec=Client)
        self.target = {
            "id": "target", "revisionId": "revision", "connectionId": "connection",
            "platformPostId": "remote", "status": "published",
            "settings": {"platform": "THREADS", "values": {}},
        }
        self.client.posts_get.return_value = {
            "id": "post", "workspaceId": "workspace", "selectedRevisionId": "revision", "targets": [self.target],
        }
        self.metrics = {
            "id": "remote", "receipt": {"postId": "post", "targetId": "target"},
            "engagements": 0, "reach": None,
        }
        self.report = {
            "reporting": {"platform": "THREADS", "workspaceId": "workspace",
                          "connectionId": "connection", "windowDays": 7}, "cachedAt": "2026-01-02T00:00:00Z",
            "stale": True, "topPosts": [self.metrics],
        }
        self.client.analytics_insights.return_value = self.report

    def load(self):
        return delivery_report(self.client, workspace_id="workspace", post_id="post",
                               revision_id="revision", target_id="target")

    def test_report_must_match_the_requested_subject(self):
        for patch in ({"workspaceId": "other"}, {"connectionId": "other"}, {"windowDays": 30},
                      {"platform": "FACEBOOK"}):
            self.client.analytics_insights.return_value = {
                **self.report, "reporting": {**self.report["reporting"], **patch},
            }
            with self.subTest(patch=patch), self.assertRaisesRegex(ValueError, "report"):
                self.load()

    def test_target_read_needs_no_reporting(self):
        target = get_delivery_target(self.client, workspace_id="workspace", post_id="post",
                                     revision_id="revision", target_id="target")
        self.assertEqual(target, self.target)
        self.client.analytics_insights.assert_not_called()
        self.client.analytics_insights.side_effect = PermissionError("stats denied")
        with self.assertRaises(PermissionError):
            self.load()

    def test_missing_ids_do_not_issue_requests(self):
        ids = dict(workspace_id="workspace", post_id="post", revision_id="revision", target_id="target")
        for field in ids:
            with self.subTest(field=field), self.assertRaises(ValueError):
                delivery_report(self.client, **{**ids, field: ""})
        self.client.posts_get.assert_not_called()

    def test_matched_metrics_and_cache_context(self):
        result = self.load()
        self.assertEqual(result.target, self.target)
        self.assertEqual(result.metrics["engagements"], 0)
        self.assertIsNone(result.metrics["reach"])
        self.assertTrue(result.reporting["stale"])
        self.assertEqual(result.reporting["cachedAt"], self.report["cachedAt"])
        self.client.analytics_insights.assert_called_once_with(
            workspace_id="workspace", connection_id="connection", window_days="7"
        )

    def test_unmatched_post_cannot_supply_metrics(self):
        for changes in [
            {"id": "other"}, {"receipt": None},
            {"receipt": {"postId": "other", "targetId": "target"}},
            {"receipt": {"postId": "post", "targetId": "other"}},
        ]:
            with self.subTest(changes=changes):
                self.report["topPosts"] = [{**self.metrics, **changes}]
                self.assertIsNone(self.load().metrics)
        self.report["topPosts"] = [self.metrics, self.metrics]
        self.assertIsNone(self.load().metrics)
        self.report["topPosts"] = []
        self.assertIsNone(self.load().metrics)

    def test_conflicting_remote_or_local_identity_withholds_metrics(self):
        for change in ({"receipt": None}, {"id": "other"}):
            self.report["topPosts"] = [self.metrics, {**self.metrics, **change}]
            self.assertIsNone(self.load().metrics)

    def test_unpublished_or_missing_id_skips_reporting(self):
        for state in ("pending", "publishing", "failed", "published"):
            self.target.update(status=state, platformPostId=None if state == "published" else "remote")
            result = self.load()
            self.assertIsNone(result.metrics)
            self.assertIsNone(result.reporting)
        self.client.analytics_insights.assert_not_called()

    def test_rejects_replaced_target_or_revision_before_reporting(self):
        post = self.client.posts_get.return_value
        for changes in [
            {"workspaceId": "other"}, {"targets": [self.target, self.target]},
            {"id": "other"}, {"selectedRevisionId": "other"}, {"targets": []},
            {"targets": [{**self.target, "revisionId": "other"}]},
        ]:
            with self.subTest(changes=changes):
                self.client.posts_get.return_value = {**post, **changes}
                with self.assertRaises(ValueError):
                    self.load()
        self.client.analytics_insights.assert_not_called()
