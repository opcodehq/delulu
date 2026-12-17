# Public TypeScript and JavaScript SDK

A portable client generated from the public portion of the existing REST contract. Node.js 20+, browsers and Workers with Fetch are supported. The distributed package has no runtime dependencies on this repository or Effect.

```ts
import { createClient } from "@delulu/sdk";

const client = createClient({
  baseUrl: "https://api.example.com",
  token: () => process.env.DELULU_API_KEY,
});

const posts = await client.request("posts.list", {
  params: { workspaceId: "workspace_..." },
  query: { limit: "20" },
});
```

Use project secrets only on trusted servers. Browser callers need appropriately scoped delegated credentials. The server remains responsible for workspace membership, scopes, roles and feature access.

The public contract covers operations implemented by the server including publishing, media, connections, analytics, articles, CMS destinations, automations, sharing and agency branding/customer resources. Internal agent runtime, administrative and billing controls are explicitly excluded. Provider callbacks, inbound webhooks and OAuth protocol endpoints remain separate protocols. An SDK operation does not imply provider approval or deployment configuration.

The token callback runs on every authenticated request. Public brand and guest review operations skip the callback and omit the bearer token. Only declared path, query and header fields are accepted; operation headers cannot replace Authorization. Cancellation uses `signal`. The client never automatically retries or follows redirects. After a failed or interrupted write, inspect its outcome before submitting again.

Actual streamed responses are bounded to 8 MiB by default (`maxResponseBytes` is configurable). `DeluluProtocolError` identifies invalid JSON, invalid UTF-8, unexpected success statuses, interrupted streams and oversized bodies; `mayHaveSucceeded` marks an unconfirmed write. `DeluluApiError` carries status, server error code, request ID and retry hints. Treat server error messages as untrusted data and avoid logging private inputs.

This package is prepared for distribution and has not been published. Evaluate locally with `npm pack --ignore-scripts` and install the resulting archive. Generation is build-only: `pnpm --filter @delulu/sdk generate`. Every API group needs an explicit public/private classification; new or stale groups fail generation. Run `test`, `typecheck` and `test:package` before release.

## Iterate through workspace posts

Use `posts:read`. Pages are ordered by creation time, newest first, then by ascending post ID for ties. A page holds 20 posts by default. Choose 1 through 100 and optionally filter by comma-separated statuses.

```js
import { iterateWorkspacePosts } from "@delulu/sdk";

for await (const post of iterateWorkspacePosts(client, {
  workspaceId: process.env.DELULU_WORKSPACE_ID,
  status: "failed,partially_failed",
  pageSize: 50,
})) {
  console.log(post.id, post.status);
}
```

Breaking out of the loop stops further reads. The iterator keeps one batch and the IDs seen so far. If totals change, IDs repeat, or a page fails validation, earlier posts may already have been processed. Restart the listing and deduplicate by ID. Each request reads its own page and count together. Concurrent changes that preserve the total can still go undetected.

## Choose a publishing account

`listWorkspaceAccounts` reads all pages with `accounts:read`. Pass `authorizationId` to restrict the result to one authorization or `signal` to cancel. Use the connection ID selected by the user. Multiple accounts can share a platform.

```js
import { listWorkspaceAccounts } from "@delulu/sdk";

const accounts = await listWorkspaceAccounts(client, {
  workspaceId: process.env.DELULU_WORKSPACE_ID,
});
const destination = accounts.find(({ id }) => id === process.env.DELULU_CONNECTION_ID);
if (!destination) throw new Error("Select an active account");
```

A changing total, repeated ID, stalled page or unexpected offset fails the lookup. Start a fresh lookup after checking the error. Each page has its own database snapshot, so changes that preserve the count can still go undetected.

## Upload a file before drafting a post

Use a workspace credential with `media:write`. Configure the exact HTTPS origin of the signed upload service independently, without a trailing slash. The origin can differ from the public media CDN. Loopback HTTP is supported for development.

```js
import { openAsBlob } from "node:fs";
import { writeFile } from "node:fs/promises";
import { uploadMedia } from "@delulu/sdk";

const media = await uploadMedia(client, {
  workspaceId: process.env.DELULU_WORKSPACE_ID,
  storageOrigin: process.env.DELULU_STORAGE_ORIGIN,
  filename: "cover.png",
  file: await openAsBlob("cover.png", { type: "image/png" }),
  altText: "Sun over the mountains",
  onReserved: (id) => writeFile("cover.media-id", id, { flag: "wx" }),
});
console.log(media.id);
```

The helper accepts a typed Blob or File and an optional AbortSignal in `signal`. It uses global Fetch for storage, omits credentials and refuses redirects. Browsers need storage CORS for PUT with Content-Type and If-None-Match. The API client handles reservation and completion. The returned media ID is ready to attach to a draft.

Use a unique checkpoint path per upload. The optional callback runs before the PUT. A failed callback stops the transfer and can leave a pending reservation. After an interruption, use `media.get` with the saved ID and `posts:read`. Reuse a ready record. If the upload succeeded but completion was interrupted, call `media.complete` with that same ID. The helper never retries an ambiguous write.

## Try a Threads image post

From a Node.js project with the packed SDK installed, copy the example and preview the request offline. The preview prints your post text, so keep it out of shared logs.

```sh
cp node_modules/@delulu/sdk/examples/threads-review.mjs .
cp node_modules/@delulu/sdk/examples/threads-review.json submission.json
node threads-review.mjs < submission.json
```

To request review, edit the file with your workspace ID, chosen Threads connection ID, ready image ID, text and a future UTC timestamp with milliseconds. Use a fresh group ID and external submission ID for each new post. Keep the exact file for recovery. Set `DELULU_API_URL` to your trusted HTTPS API origin and supply `DELULU_API_KEY` with `posts:write` through your server's secret manager.

```sh
node threads-review.mjs --submit-for-review < submission.json
```

This command creates a review request. A separate reviewer can approve it for scheduled publication. Save the returned post, revision and target IDs for delivery tracking. If the response is lost, check the workspace first. Replay the unchanged file to recover the original submission. Reusing an ID with a changed request can return HTTP 409.

## Follow a delivery into provider reporting

Save the workspace ID, post ID, selected revision ID and each target ID when scheduling. After a publishing notification, read the selected target with `posts:read`. This makes one API request and requires no analytics access.

```ts
import { getDeliveryTarget } from "@delulu/sdk";

const selection = { workspaceId, postId, revisionId, targetId };
const target = await getDeliveryTarget(client, selection);
console.log(target.status, target.platformPostId);
```

For a client with both `posts:read` and `stats:read`, use the same selection to include seven-day insights. Either helper accepts an optional `signal` in the selection.

```ts
import { deliveryReport } from "@delulu/sdk";

const result = await deliveryReport(client, selection);
console.log(result.target.status, result.metrics?.impressions ?? "unavailable");
```

Both helpers reject a different workspace, post, selected revision or target. Reporting runs only for a published target with a provider ID. Missing or ambiguous matches leave `metrics` null and preserve the receipt on `target`. Check `reporting?.stale` and `reporting?.cachedAt` before displaying cached values. Analytics access can fail after successful publication. Use `getDeliveryTarget` to check the outcome before considering another write.

Deploy the updated API before upgrading the report helper. It checks that `reporting.workspaceId` and `reporting.connectionId` match the selection and that `reporting.windowDays` is seven. The platform must also match the target settings. Missing or mismatched selection values fail the report. Two rows claiming the same provider ID or target ID leave metrics unavailable. For Instagram and Pinterest, `reporting.historyStart` gives the earliest supported account date in UTC. A null value means no fixed cutoff is declared. It does not guarantee complete history.

## Verify completion webhooks

Use the endpoint signing secret and expected workspace ID from server
configuration. Keep both independent of the request. Pass the original request stream to enforce the 64 KiB limit as bytes arrive.
If your framework already buffers requests, set its limit to 64 KiB and pass
the raw bytes as a `Uint8Array`. Preserve the
`svix-id`, `svix-timestamp` and `svix-signature` headers.
Post completions are enabled by default. Enable analytics only for an
endpoint enrolled for both event types.

Use a Fetch `Request` on a server with Web Crypto. Invalid requests reject the promise.

```js
import { verifyCompletionWebhook } from "@delulu/sdk"

export async function receive(request, workspaceId, endpointSecret) {
  if (!request.body) throw new Error("Missing request body")
  return verifyCompletionWebhook({
    body: request.body,
    signal: request.signal,
    headers: request.headers,
    workspaceId,
    secret: endpointSecret,
    analytics: true,
  })
}
```

The helper checks the [Svix signature](https://docs.svix.com/receiving/verifying-payloads/how-manual),
allows five minutes of clock skew on the delivery timestamp, and validates
the workspace, version and event data. An older event can be delivered again
with a fresh signature. Reject verification failures without logging the
request. Store a unique receipt for each pair of workspace ID and event
`id` before acknowledging delivery. Acknowledge an already recorded event
without processing it again.

## Instagram authorization

Request publishing access with an empty body. Set `includeInsights` for analytics. Existing integrations that rely on comment and message automations must set `includeAutomations: true` on connect and reconnect. Both options are independent. The returned URL starts consent and does not prove that the account granted all permissions.

```ts
const consent = await client.request("connections.mint", {
  params: { workspaceId: "workspace_...", platform: "INSTAGRAM" },
  body: { includeInsights: true },
});
```

The CLI requests insights by default. Use `delulu connect instagram --include-automations` for accounts that need the additional permissions. The dashboard offers both choices in the account's reconnect menu.

## Channel publishing

Use `channelDestinations.list` with `accounts:read` to discover verified destinations. Manage credentials only on a trusted server with `accounts:write`. The workspace must have channel publishing enabled. Keep bot tokens in request bodies and out of logs.

```ts
const params = { workspaceId };
const { destinations, available } = await client.request("channelDestinations.list", { params });
if (!available || !destinations.some(site => site.id === destinationId)) {
  throw new Error("Select a verified destination");
}
const draft = await client.request("channelMessages.create", {
  params,
  body: {
    content: { text: "Release notes", format: "plain_text", media: [] },
    idempotencyKey: draftKey,
  },
});
```

With approval for the saved version and destination, use `channelMessages.send` with `params: { workspaceId, id: draft.id }` and body `{ expectedVersion: draft.draftVersion, destinationIds: [destinationId], options: {}, idempotencyKey: sendKey }`. Add a future ISO timestamp in `scheduledAt` for delayed delivery. Omission queues immediately.

Persist each key and the exact request before sending. Replaying a send after its due time returns existing receipts. Inspect each destination with `channelMessages.get` before retrying. Verify unknown outcomes in the destination and reconcile with `channelMessages.resolve`. Use `channelMessages.edit` for a confirmed delivery. Reading drafts needs `posts:read`. Writes need `posts:write` and the corresponding workspace permissions.
