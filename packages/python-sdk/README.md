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
page = client.posts_list(workspace_id=os.environ["DELULU_WORKSPACE_ID"], limit="20")
for post in page["data"]:
    print(post["id"])
```

Use an HTTPS API origin. Plain HTTP works only on loopback for local development. The client resolves callable tokens for each authenticated operation. Public calls omit authorization. API keys and membership still determine which resources the server permits.

Methods use snake case and keyword-only arguments. JSON bodies and responses retain the wire field names. `Client.operations` maps public operation IDs to Python methods. Generated annotations describe the contract for editors and static type checkers. The server validates payloads. Signed media uploads go directly to the upload URL with the supplied upload headers, without the API credential.

The default socket timeout is 30 seconds and the response limit is 8 MiB. Configure `timeout` in seconds and `max_response_bytes` in bytes. There are no automatic retries or redirects. Inspect `ApiError.status`, `code`, `request_id` and `retry_after` on rejection. When `ProtocolError.may_have_succeeded` is true, check the remote state before repeating a write.

## Development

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
