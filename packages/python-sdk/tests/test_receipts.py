"""Exercise the completion log from an installed wheel."""
import base64
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import hmac
import io
import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import time
from unittest import TestCase

from delulu_sdk.examples.receive_completion import receive
from test_completion import events, fixture


def delivery(name="post", *, workspace="workspace_fixture", message="msg_first", **changes):
    event = json.loads(events[name]["body"])
    event.update(workspaceId=workspace, **changes)
    body = json.dumps(event).encode()
    stamp = str(int(time.time()))
    key = base64.b64decode(fixture["secret"][6:])
    signature = hmac.digest(key, f"{message}.{stamp}.".encode() + body, "sha256")
    headers = {"svix-id": message, "svix-timestamp": stamp,
               "svix-signature": "v1," + base64.b64encode(signature).decode()}
    return dict(body=io.BytesIO(body), headers=headers, workspace_id=workspace, secret=fixture["secret"])


class ReceiptTests(TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name) / "receipts.sqlite"

    def test_replay_after_reopen_and_concurrent_delivery(self):
        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(lambda i: receive(self.path, **delivery(message=f"msg_{i}")), range(8)))
        self.assertEqual(results.count("recorded"), 1)
        self.assertEqual(results.count("duplicate"), 7)
        self.assertEqual(receive(self.path, **delivery(message="msg_later")), "duplicate")
        self.assertEqual(receive(self.path, **delivery(workspace="second")), "recorded")
        self.assertEqual(receive(self.path, **delivery("analytics"), analytics=True), "recorded")

    def test_rejects_before_storage_and_conflicting_reuse(self):
        for request in (delivery() | {"workspace_id": "other"}, delivery() | {"headers": {}}, delivery("analytics")):
            with self.assertRaises(ValueError):
                receive(self.path, **request)
        self.assertFalse(self.path.exists())
        self.assertEqual(receive(self.path, **delivery()), "recorded")
        with self.assertRaisesRegex(ValueError, "Conflicting"):
            receive(self.path, **delivery(occurredAt="2025-01-01T00:00:00Z"))
        self.assertEqual(receive(self.path, **delivery()), "duplicate")

    def test_storage_failure_does_not_acknowledge(self):
        with self.assertRaises(sqlite3.OperationalError):
            receive(self.path / "missing", **delivery())
        self.assertEqual(receive(self.path, **delivery()), "recorded")

    def test_failed_write_can_be_retried(self):
        self.assertEqual(receive(self.path, **delivery()), "recorded")
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("""CREATE TRIGGER interrupt BEFORE INSERT ON completions
                          BEGIN SELECT RAISE(ABORT, 'storage failure'); END""")
        with self.assertRaises(sqlite3.IntegrityError):
            receive(self.path, **delivery(workspace="second"))
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("DROP TRIGGER interrupt")
        self.assertEqual(receive(self.path, **delivery(workspace="second")), "recorded")
