import unittest
from unittest.mock import Mock, call

from delulu_sdk import Client, list_workspace_accounts


class Accounts(unittest.TestCase):
    first = {"offset": 0, "total": 2, "data": [{"id": "one", "authorizationId": "grant"}]}
    second = {"offset": 1, "total": 2, "data": [{"id": "two", "authorizationId": "grant"}]}

    def test_short_pages_preserve_authorization(self):
        client = Mock(spec=Client)
        client.connections_list.side_effect = [self.first, self.second]
        accounts = list_workspace_accounts(client, workspace_id="ws", authorization_id="grant")
        self.assertEqual(accounts, self.first["data"] + self.second["data"])
        self.assertEqual(client.connections_list.call_args_list, [
            call(workspace_id="ws", authorization_id="grant", limit="100", offset=str(offset))
            for offset in (0, 1)
        ])

    def test_inconsistent_pages_and_retry(self):
        for patch in ({"offset": 0}, {"offset": True}, {"total": 3}, {"total": 2.5},
                      {"data": []}, {"data": self.first["data"]}, {"data": [None]},
                      {"data": [{"id": "two"}]}, {"data": [{"id": "", "authorizationId": "grant"}]}):
            with self.subTest(patch=patch):
                client = Mock(spec=Client)
                client.connections_list.side_effect = [
                    self.first, {**self.second, **patch}, {"offset": 0, "total": 0, "data": []},
                ]
                with self.assertRaisesRegex(ValueError, "pagination"):
                    list_workspace_accounts(client, workspace_id="ws", authorization_id="grant")
                self.assertEqual(list_workspace_accounts(client, workspace_id="ws"), [])
