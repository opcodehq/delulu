import unittest
from unittest.mock import Mock, call

from delulu_sdk import Client, iter_workspace_posts


class Posts(unittest.TestCase):
    def test_lazy_filtered_pages(self):
        client = Mock(spec=Client)
        post = {"id": "p", "workspaceId": "ws", "status": "published"}
        client.posts_list.side_effect = [
            {"offset": 0, "total": 2, "data": [post]},
            {"offset": 1, "total": 2, "data": [{**post, "id": "q", "status": "failed"}]},
        ]
        rows = iter_workspace_posts(client, workspace_id="ws", status="published, failed", page_size=2)
        client.posts_list.assert_not_called()
        self.assertEqual(next(rows), post)
        self.assertEqual(client.posts_list.call_count, 1)
        self.assertEqual([row["id"] for row in rows], ["q"])
        self.assertEqual(client.posts_list.call_args_list, [
            call(workspace_id="ws", status="published, failed", offset=str(i), limit="2")
            for i in range(2)
        ])

    def test_invalid_page(self):
        client = Mock(spec=Client)
        post = {"id": "p", "workspaceId": "ws", "status": "published"}
        for invalid in [post, {**post, "id": "q", "workspaceId": "foreign"},
                        {**post, "id": "q", "status": "draft"}]:
            client.posts_list.return_value = {"offset": 0, "total": 2, "data": [post, invalid]}
            with self.assertRaisesRegex(ValueError, "pagination"):
                next(iter_workspace_posts(client, workspace_id="ws", status="published"))
        for size in (True, 0, 101, 1.5):
            with self.assertRaises(ValueError):
                next(iter_workspace_posts(client, workspace_id="ws", page_size=size))

    def test_changed_listing(self):
        client = Mock(spec=Client)
        post = {"id": "p", "workspaceId": "ws", "status": "published"}
        for count, key in [(2, "p"), (3, "q")]:
            client.posts_list.side_effect = [
                {"offset": 0, "total": 2, "data": [post]},
                {"offset": 1, "total": count, "data": [{**post, "id": key}]},
            ]
            rows = iter_workspace_posts(client, workspace_id="ws")
            self.assertEqual(next(rows), post)
            with self.assertRaisesRegex(ValueError, "pagination"):
                next(rows)
