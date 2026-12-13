"""External wheel consumer for the loopback API acceptance scenario."""

from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
import json
import os
import secrets
import sys
from urllib.parse import urlsplit
from uuid import uuid4

sys.path.insert(0, os.environ["SDK"])
from delulu_sdk import ApiError, Client, delivery_report

origin = os.environ["ORIGIN"]
assert urlsplit(origin).hostname == "127.0.0.1"
workspace = os.environ["WORKSPACE"]
client = Client(origin, token=os.environ["KEY"])


@contextmanager
def denied(status):
    try:
        yield
    except ApiError as exc:
        assert exc.status == status, exc.status
    else:
        raise AssertionError(f"Expected HTTP {status}")


def submit():
    accounts = client.connections_list(workspace_id=workspace)
    account, = accounts["data"]
    assert accounts["total"] == 1 and account["platform"] == "THREADS"
    group = "post_group_" + secrets.token_urlsafe(9)
    when = datetime.now(UTC) + timedelta(hours=1)
    scheduled = when.isoformat(timespec="milliseconds").replace("+00:00", "Z")
    body = {
        "externalSubmissionId": str(uuid4()), "intent": "schedule", "submitForReview": True,
        "groups": [{"id": group, "isDefault": True, "segments": [{"text": "Release notes", "media": []}]}],
        "targets": [{
            "connectionId": account["id"], "groupId": group, "scheduledAt": scheduled,
            "settings": {"platform": "THREADS", "values": {"replyControl": "everyone"}},
        }],
    }
    post = client.posts_create(workspace_id=workspace, body=body)
    revision = post["selectedRevisionId"]
    assert revision and post["status"] == "pending_review"
    replay = client.posts_create(workspace_id=workspace, body=body)
    assert replay["id"] == post["id"] and replay["selectedRevisionId"] == revision
    with denied(409):
        client.posts_create(workspace_id=workspace, body={**body, "submitForReview": False})
    with denied(403):
        approve_revision(post["id"], revision)
    return {
        "postId": post["id"], "revisionId": revision, "targetId": post["targets"][0]["id"],
        "scheduledAt": scheduled, "connectionId": account["id"],
    }


def approve_revision(post_id, revision_id):
    return client.reviews_act(workspace_id=workspace, post_id=post_id,
                              body={"action": "approve", "expectedRevisionId": revision_id})


def read(submission):
    return delivery_report(client, workspace_id=workspace, post_id=submission["postId"],
                           revision_id=submission["revisionId"], target_id=submission["targetId"])


def approve(submission):
    post_id, revision = submission["postId"], submission["revisionId"]
    review = client.reviews_get_for_post(workspace_id=workspace, post_id=post_id)
    assert review["status"] == "pending" and review["revisionId"] == revision
    with denied(409):
        approve_revision(post_id, "stale")
    approved = approve_revision(post_id, revision)
    assert approved["status"] == "approved"
    post = client.posts_get(workspace_id=workspace, id=post_id)
    assert post["status"] == "scheduled" and post["selectedRevisionId"] == revision
    pending = read(submission)
    assert pending.target["scheduledAt"] == submission["scheduledAt"]
    assert pending.target["platformPostId"] is None
    assert pending.metrics is None and pending.reporting is None
    with denied(403):
        client.analytics_operational(workspace_id=workspace)
    return {"postId": post_id, "status": post["status"]}


def receipt(submission):
    result = read(submission)
    target = result.target
    assert target["status"] == "published" and target["attempts"] == 1
    assert target["connectionId"] == submission["connectionId"]
    assert target["platformPostUrl"] == "https://threads.example.test/post/" + submission["targetId"]
    datetime.fromisoformat(target["postedAt"])
    counts = client.analytics_operational(workspace_id=workspace)["counts"]
    assert counts["totalPosts"] == counts["published"] == 1
    assert counts["scheduled"] == counts["pendingReview"] == 0
    assert result.reporting["platform"] == "THREADS" and not result.reporting["stale"]
    metrics = result.metrics
    assert metrics["id"] == target["platformPostId"]
    assert metrics["impressions"] == 37 and metrics["reach"] is None and metrics["engagements"] == 0
    assert read(submission).metrics == metrics
    return {"postId": submission["postId"], "status": target["status"], "remoteId": metrics["id"]}


action = sys.argv[1]
if action == "submit":
    result = submit()
else:
    handler = {"approve": approve, "receipt": receipt}[action]
    result = handler(json.loads(os.environ["SUBMISSION"]))
print(json.dumps(result))
