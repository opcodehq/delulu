"""A single-host completion log. Return success to the sender only after receive returns."""
from contextlib import closing
from hashlib import sha256
import json
from pathlib import Path
import sqlite3
from typing import BinaryIO, Literal, Mapping

from delulu_sdk import verify_completion_webhook


def receive(database: Path, *, body: bytes | BinaryIO, headers: Mapping[str, str],
            workspace_id: str, secret: str, analytics: bool = False) -> Literal["recorded", "duplicate"]:
    event = verify_completion_webhook(
        body=body, headers=headers, workspace_id=workspace_id, secret=secret, analytics=analytics,
    )
    # Delivery IDs and signatures can change on replay. Compare the verified event instead.
    digest = sha256(json.dumps(event, sort_keys=True, separators=(",", ":")).encode()).digest()
    key = (workspace_id, event["id"])
    subject = (event["data"]["postId"] if event["type"] == "post.completed"
               else event["data"]["connectionId"])
    with closing(sqlite3.connect(database)) as db, db:
        db.execute("""CREATE TABLE IF NOT EXISTS completions (
            workspace_id TEXT NOT NULL, event_id TEXT NOT NULL, digest BLOB NOT NULL,
            kind TEXT NOT NULL, subject TEXT NOT NULL, occurred_at TEXT NOT NULL,
            PRIMARY KEY (workspace_id, event_id)
        )""")
        inserted = db.execute("""
            INSERT INTO completions (workspace_id, event_id, digest, kind, subject, occurred_at)
            VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (workspace_id, event_id) DO NOTHING
        """, (*key, digest, event["type"], subject, event["occurredAt"]))
        if inserted.rowcount == 1:
            # Put any additional local writes here, in the same transaction.
            return "recorded"
        saved, = db.execute(
            "SELECT digest FROM completions WHERE workspace_id = ? AND event_id = ?", key,
        ).fetchone()
        if saved != digest:
            raise ValueError("Conflicting completion event")
        return "duplicate"
