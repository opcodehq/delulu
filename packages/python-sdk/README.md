# Delulu Python SDK

Python 3.11+ with no runtime dependencies. Build from the repository root. This package has not been published to a registry.

```sh
python3 -m pip install ./packages/python-sdk
```

Use a workspace-scoped API key or delegated access token on a trusted server. Keep tokens out of URLs, logs and application source.

```python
import os
from delulu_sdk import Client

client = Client(os.environ["DELULU_API_URL"], token=lambda: os.environ["DELULU_TOKEN"])
workspace = os.environ["DELULU_WORKSPACE_ID"]
page = client.posts_list(workspace_id=workspace, limit="20")
for post in page["data"]:
    print(post["id"])
```

Use an HTTPS API origin. Plain HTTP works only on loopback for local development. The client resolves callable tokens for each authenticated operation. Public calls omit authorization. API keys and membership still determine which resources the server permits.

Methods use snake case and keyword-only arguments. JSON bodies and responses retain the wire field names. `Client.operations` maps public operation IDs to Python methods. Generated annotations describe the contract for editors and static type checkers. The server validates payloads. Signed media uploads go directly to the upload URL with the supplied upload headers, without the API credential.

The default socket timeout is 30 seconds and the response limit is 8 MiB. Configure `timeout` in seconds and `max_response_bytes` in bytes. There are no automatic retries or redirects. Inspect `ApiError.status`, `code`, `request_id` and `retry_after` on rejection. When `ProtocolError.may_have_succeeded` is true, check the remote state before repeating a write.

## Iterate through workspace posts

Use `posts:read`. Pages are ordered by creation time, newest first, then by ascending post ID for ties. A page holds 20 posts by default. Choose 1 through 100 and optionally filter by comma-separated statuses.

```python
from delulu_sdk import iter_workspace_posts

for post in iter_workspace_posts(client, workspace_id=workspace,
                                 status="failed,partially_failed", page_size=50):
    print(post["id"], post["status"])
```

Breaking out of the loop stops further reads. The iterator keeps one batch and the IDs seen so far. If totals change, IDs repeat, or a page fails validation, earlier posts may already have been processed. Restart the listing and deduplicate by ID. Each request reads its own page and count together. Concurrent changes that preserve the total can still go undetected.

## Choose a publishing account

`list_workspace_accounts` reads all pages with `accounts:read`. Pass `authorization_id` to restrict the result to one authorization. Use the connection ID selected by the user. Multiple accounts can share a platform.

```python
from delulu_sdk import list_workspace_accounts

accounts = list_workspace_accounts(client, workspace_id=os.environ["DELULU_WORKSPACE_ID"])
selected = os.environ["DELULU_CONNECTION_ID"]
destination = next((item for item in accounts if item["id"] == selected), None)
if destination is None:
    raise ValueError("Select an active account")
```

A changing total, repeated ID, stalled page or unexpected offset fails the lookup. Start a fresh lookup after checking the error. Each page has its own database snapshot, so changes that preserve the count can still go undetected.

## Upload a file before drafting a post

Use a workspace credential with `media:write`. Configure the exact HTTPS origin of the signed upload service independently, without a trailing slash. The origin can differ from the public media CDN. Loopback HTTP works for development.

```python
import os
from pathlib import Path
from delulu_sdk import upload_media

def save_reservation(media_id: str) -> None:
    with open("cover.media-id", "x") as checkpoint:
        checkpoint.write(media_id)

media = upload_media(
    client,
    workspace_id=os.environ["DELULU_WORKSPACE_ID"],
    storage_origin=os.environ["DELULU_STORAGE_ORIGIN"],
    filename="cover.png",
    content_type="image/png",
    data=Path("cover.png").read_bytes(),
    alt_text="Sun over the mountains",
    on_reserved=save_reservation,
)
print(media["id"])
```

This helper takes in-memory bytes. It uses the client socket timeout and a separate credential-free storage connection. It refuses redirects and returns only a matching ready record. Use a unique checkpoint path per upload. A failed callback stops the PUT and can leave a pending reservation.

After an interruption, use `client.media_get(workspace_id=workspace_id, id=media_id)` with the saved ID and `posts:read`. Reuse a ready record. If the PUT succeeded but completion was interrupted, call `client.media_complete(workspace_id=workspace_id, body=[{"mediaId": media_id}])`. The helper never retries an ambiguous write.

## Follow a scheduled delivery

Save the post ID, selected revision ID and target ID from the scheduling response. Use `get_delivery_target` with `posts:read` to check delivery in one request. Use `delivery_report` with both `posts:read` and `stats:read` to include matching analytics.

```python
import os
from delulu_sdk import Client, delivery_report, get_delivery_target

client = Client(os.environ["DELULU_API_URL"], token=os.environ["DELULU_TOKEN"])
selection = dict(
    workspace_id=os.environ["DELULU_WORKSPACE_ID"],
    post_id=os.environ["DELULU_POST_ID"],
    revision_id=os.environ["DELULU_REVISION_ID"],
    target_id=os.environ["DELULU_TARGET_ID"],
)
target = get_delivery_target(client, **selection)
print(target["status"], target["platformPostId"])

```

For a credential with both scopes, read the target and metrics together using the same selection.

```python
result = delivery_report(client, **selection)
if result.reporting is not None:
    print("Cached at", result.reporting["cachedAt"], "Stale", result.reporting["stale"])
if result.metrics is not None:
    print("Engagements", result.metrics["engagements"])
```

Both helpers raise `ValueError` for a different workspace, post, selected revision or target. The report requests seven-day insights only for a published target with a provider ID. The report must match the workspace, connection, platform and seven-day window. It does not poll. A missing or ambiguous match in the provider ranking yields `metrics=None`. An individual count can be zero or unavailable. An insights request can fail after successful publication. Use `get_delivery_target` to check the receipt before considering another write.

Deploy the updated API before upgrading the report helper. It checks that `reporting.workspaceId` and `reporting.connectionId` match the selection and that `reporting.windowDays` is seven. Missing or mismatched values fail the report. For Instagram and Pinterest, `reporting.historyStart` gives the earliest supported account date in UTC. A null value means no fixed cutoff is declared. It does not guarantee complete history.

## Verify completion webhooks

Use the endpoint signing secret and expected workspace ID from server
configuration. Keep both independent of the request. Pass a binary stream limited to this request and configure a read timeout.
The verifier reads at most 64 KiB plus one byte to detect overflow. The caller
retains ownership of the stream. Preserve the
`svix-id`, `svix-timestamp` and `svix-signature` headers.
Post completions are enabled by default. Enable analytics only for an
endpoint enrolled for both event types.

If your framework buffers the request, cap the body at 64 KiB and pass raw `bytes`. Supply headers as a mapping of strings. Invalid requests raise `ValueError`.

```python
from delulu_sdk import verify_completion_webhook

def receive(raw_body, headers, workspace_id, endpoint_secret):
    return verify_completion_webhook(
        body=raw_body, headers=headers, workspace_id=workspace_id,
        secret=endpoint_secret, analytics=True,
    )
```

The helper checks the [Svix signature](https://docs.svix.com/receiving/verifying-payloads/how-manual),
allows five minutes of clock skew on the delivery timestamp, and validates
the workspace, version and event data. An older event can be delivered again
with a fresh signature. Reject verification failures without logging the
request. Store a unique receipt for each pair of workspace ID and event
`id` before acknowledging delivery. Acknowledge an already recorded event
without processing it again.

### Record each completion once

The installed Python receiver example uses a local SQLite file. From the repository root, run `python3 packages/python-sdk/verify.py` to exercise it with a temporary installation and synthetic signed events. To use it in a single-host test project, use an absolute path in a private, persistent directory.

```python
from pathlib import Path
from delulu_sdk.examples.receive_completion import receive

def handle(raw_body, headers, configured_workspace, signing_secret):
    receive(Path("/var/lib/my-app/completions.sqlite"),
            body=raw_body, headers=headers,
            workspace_id=configured_workspace, secret=signing_secret)
    return 204
```

A new event and an identical replay both return successfully. The log stores identifiers, type, occurrence time and a digest. A different payload reusing the same workspace and event ID raises `ValueError`. Reject invalid requests and investigate conflicting events. Return a retryable failure if the database is unavailable. Never acknowledge a failed commit.

The transaction covers only the local log. For multiple hosts use a shared database with the same unique key. If the event triggers external work, enqueue it in that transaction and use the event key for downstream idempotency. Keep receipts through the entire replay period.

## Development

The local scenario uses separate author, reviewer and reader keys, replays a worker job and checks synthetic provider metrics.

After regenerating the public OpenAPI contract, run `python3 packages/python-sdk/generate.py`. Run `python3 packages/python-sdk/verify.py` with pip, setuptools 68+ and wheel installed to check generation, build a wheel and run the tests against an isolated installation. Add `--api` with the disposable PostgreSQL setup from docs/TESTING.md to run the API integration suite against that installation.

## Channel publishing

Use `client.channel_destinations_list(workspace_id=workspace_id)` with `accounts:read` to inspect availability and verified destinations. Keep connection credentials on trusted servers. To page through drafts with `posts:read`, pass each opaque cursor to the same workspace.

```python
cursor = None
while True:
    page = client.channel_messages_list(workspace_id=workspace_id, cursor=cursor)
    for draft in page["data"]:
        print(draft["id"], draft["draftVersion"])
    cursor = page["nextCursor"]
    if cursor is None:
        break
```

For an authorized send, use `client.channel_messages_send(workspace_id=workspace_id, id=message_id, body=selection)`. The [channel publishing guide](../sdk/README.md#channel-publishing) describes the wire fields and receipt recovery. Preserve the same request and idempotency key after an interruption. An unknown delivery requires verification at the destination before resolution.
