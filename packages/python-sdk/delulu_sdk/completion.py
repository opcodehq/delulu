"""Verify version 1 completion events before using any payload fields."""

import base64
from collections.abc import Mapping
from datetime import date, datetime
import hmac
import json
import re
import time
from typing import BinaryIO, Literal, TypedDict


class _Envelope(TypedDict):
    id: str
    workspaceId: str
    version: Literal[1]
    occurredAt: str


class _PostData(TypedDict):
    postId: str
    revisionId: str
    status: Literal["published", "partially_failed", "failed"]
    published: int
    failed: int


class _ReportData(TypedDict):
    connectionId: str
    windowDays: int
    since: str
    until: str


class PostCompletion(_Envelope):
    type: Literal["post.completed"]
    data: _PostData


class AnalyticsCompletion(_Envelope):
    type: Literal["analytics.completed"]
    data: _ReportData


def _identifier(value):
    return isinstance(value, str) and bool(value)


def _matches(event, workspace_id, analytics):
    if not isinstance(event, dict) or not _identifier(workspace_id) or event.get("workspaceId") != workspace_id:
        return False
    if type(event.get("version")) is not int or event["version"] != 1:
        return False
    if not re.fullmatch(r"evt_[A-Za-z0-9_-]{1,180}", event["id"]):
        return False
    occurred = event["occurredAt"]
    if not re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)", occurred):
        return False
    datetime.fromisoformat(occurred)
    data = event["data"]
    if not isinstance(data, dict):
        return False
    if event["type"] == "post.completed":
        published, failed = data["published"], data["failed"]
        if not all(type(n) is int and 0 <= n <= 2**53 - 1 for n in (published, failed)):
            return False
        status = "published" if not failed else "failed" if not published else "partially_failed"
        return (published + failed > 0 and data["status"] == status
                and _identifier(data["postId"]) and _identifier(data["revisionId"]))
    if event["type"] != "analytics.completed" or analytics is not True:
        return False
    days = data["windowDays"]
    since, until = date.fromisoformat(data["since"]), date.fromisoformat(data["until"])
    return (_identifier(data["connectionId"]) and type(days) is int and 0 < days <= 90
            and since.isoformat() == data["since"] and until.isoformat() == data["until"]
            and (until - since).days == days)


def _authenticate(body, headers, secret):
    fields = {}
    for name, value in headers.items():
        key = name.lower()
        if key in ("svix-id", "svix-timestamp", "svix-signature"):
            if key in fields:
                return False
            fields[key] = value
    message_id, stamp = fields["svix-id"], fields["svix-timestamp"]
    signatures = fields["svix-signature"]
    if not re.fullmatch(r"msg_[A-Za-z0-9_-]{1,180}", message_id) or not re.fullmatch(r"[1-9][0-9]{0,11}", stamp):
        return False
    if abs(int(time.time()) - int(stamp)) > 300 or len(signatures) > 4096:
        return False
    if ", " in signatures or not secret.startswith("whsec_"):
        return False
    key = base64.b64decode(secret[6:], validate=True)
    if not key or base64.b64encode(key).decode("ascii") != secret[6:]:
        return False
    signed = f"{message_id}.{stamp}.".encode("ascii") + body
    expected = b"v1," + base64.b64encode(hmac.digest(key, signed, "sha256"))
    return any(hmac.compare_digest(expected, entry) for entry in signatures.encode("ascii").split(b" "))


_MAX_BYTES = 65536


def _snapshot(body: bytes | BinaryIO) -> bytes:
    if type(body) is bytes:
        if len(body) <= _MAX_BYTES:
            return body
        raise ValueError
    buffer = bytearray()
    while True:
        # A short read need not be EOF. Probe one extra byte at the limit.
        remaining = _MAX_BYTES - len(buffer)
        chunk = body.read(remaining + 1)
        if type(chunk) is not bytes or len(chunk) > remaining:
            raise ValueError
        if not chunk:
            return bytes(buffer)
        buffer.extend(chunk)


def verify_completion_webhook(*, body: bytes | BinaryIO, headers: Mapping[str, str], secret: str,
                              workspace_id: str, analytics: bool = False) -> PostCompletion | AnalyticsCompletion:
    """Check raw request bytes, the delivery timestamp, workspace and event contract."""
    try:
        raw = _snapshot(body)
        if _authenticate(raw, headers, secret):
            event = json.loads(raw.decode("utf-8"))
            if _matches(event, workspace_id, analytics):
                return event
    except (OSError, ValueError, KeyError, TypeError, AttributeError, RecursionError, OverflowError):
        pass
    raise ValueError("Invalid completion webhook")
