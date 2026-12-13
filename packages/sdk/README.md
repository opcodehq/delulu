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

The token callback runs on every authenticated request. Only declared path, query and header fields are accepted; operation headers cannot replace Authorization. Cancellation uses `signal`. The client never automatically retries or follows redirects. After a failed or interrupted write, inspect its outcome before submitting again.

Actual streamed responses are bounded to 8 MiB by default (`maxResponseBytes` is configurable). `DeluluProtocolError` identifies invalid JSON, invalid UTF-8, unexpected success statuses, interrupted streams and oversized bodies; `mayHaveSucceeded` marks an unconfirmed write. `DeluluApiError` carries status, server error code, request ID and retry hints. Treat server error messages as untrusted data and avoid logging private inputs.

This package is prepared for distribution and has not been published. Evaluate locally with `npm pack --ignore-scripts` and install the resulting archive. Generation is build-only: `pnpm --filter @delulu/sdk generate`. Every API group needs an explicit public/private classification; new or stale groups fail generation. Run `test`, `typecheck` and `test:package` before release.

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
