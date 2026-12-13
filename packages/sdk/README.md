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

## Follow a delivery into provider reporting

Copy `node_modules/@delulu/sdk/examples/delivery-report.mjs` beside your server script. Use a client with `posts:read` and `stats:read` for the same workspace. Save the selected revision ID and each target ID from the scheduled post. After a publishing notification, check an individual target using those saved IDs.

```js
import { deliveryReport } from "./delivery-report.mjs";

const { target, metrics, reporting } = await deliveryReport(client, {
  workspaceId,
  postId,
  revisionId,
  targetId,
});
console.log(target.status, metrics?.impressions ?? "unavailable");
```

The example rejects a replaced revision or target. It skips reporting until the target is published with a provider ID. A provider may omit the post from its recent results. In that case `metrics` is null and the delivery receipt remains available on `target`. Check `reporting?.stale` and `reporting?.cachedAt` before displaying cached values. An analytics access error can occur after successful publication. Check `posts.get` before taking any further publishing action.

## Instagram authorization

Request publishing access with an empty body. Set `includeInsights` for analytics. Existing integrations that rely on comment and message automations must set `includeAutomations: true` on connect and reconnect. Both options are independent. The returned URL starts consent and does not prove that the account granted all permissions.

```ts
const consent = await client.request("connections.mint", {
  params: { workspaceId: "workspace_...", platform: "INSTAGRAM" },
  body: { includeInsights: true },
});
```

The CLI requests insights by default. Use `delulu connect instagram --include-automations` for accounts that need the additional permissions. The dashboard offers both choices in the account's reconnect menu.
