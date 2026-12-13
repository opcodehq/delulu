# Article publishing implementation

This slice adds a separate article model, CMS connections and immutable publication selections. Social post storage and adapters remain independent. An article revision records the typed document, title and summary; the selected publication records its own destination, options and revision. A saved edit has no remote side effect.

## Acceptance matrix

| Boundary | Required evidence |
| --- | --- |
| Authoring | Empty/populated lists; typed blocks, title and summary round-trip; creation retries deduplicate; stale saves conflict; two concurrent saves produce one revision. |
| Isolation | A connection, image or article from another workspace is rejected; read-only roles cannot author; only owners/admins select remote operations; revoked actor or disconnected connection stops queued execution. |
| Selection | Saving after scheduling preserves the chosen revision; explicit update requires a confirmed remote identity; cancellation before claim sends nothing; retry selects the same failed operation. |
| Provider outcomes | A successful receipt preserves remote identity; rejected writes are safely retryable; response loss is unknown and never automatically resent; stale running executions become unknown; remote status mismatch is visible. |
| Recovery | Cancelled/confirmed-failed creation permits a new selection; unknown outcomes block new creation; reconciliation reads a user-selected remote post and requires matching content/status; update never falls back to create. |
| Connections | Public HTTPS with pinned public IPv4/TLS hostname verification; no redirects or unbounded response; credentials encrypted and absent from views; WordPress.com state is recipient/workspace-bound, expiring and single-use. |
| UI | Real article editor, saved revision selection and history; failure/retry, mobile/light/dark, keyboard and touch targets; workspace switch resets editor state. |

## Runtime and access boundaries

Self-hosted WordPress uses Application Passwords and a DNS-pinned HTTPS transport. It connects to the validated public IPv4 address while verifying the original hostname through TLS SNI. Redirects are never followed. IPv6-only sites are currently unsupported. The Workers runtime does not supply the required pinned transport; its API explicitly reports self-hosted connections unavailable. Do not replace this with an unpinned DNS preflight.

WordPress.com authorization uses a fixed provider origin and a configured application (`WORDPRESS_COM_CLIENT_ID`, `WORDPRESS_COM_CLIENT_SECRET`, `WORDPRESS_COM_REDIRECT_URI`). Register the dashboard's `/articles/wordpress-callback` URL. Missing configuration disables the connect action. Native provider approval and live OAuth/publishing require separately authorized acceptance.

The provider scopes include posts, media and user information for the permission probe. The [official OAuth documentation](https://developer.wordpress.com/docs/api/oauth2/) describes the authorization-code exchange and available scopes. Self-hosted credential behavior follows the [REST authentication documentation](https://developer.wordpress.org/rest-api/using-the-rest-api/authentication/); article mapping follows the [posts reference](https://developer.wordpress.org/rest-api/reference/posts/).

## Shopify, Wix and Webflow destinations

The same tables, lifecycle, feature flag, workspace authorization and quota checks serve all providers. Provider behavior sits behind one small seam (`packages/services/src/article-destination.ts`): each client module exports `publish`, `verify`, `validate` and remote-ID normalization, while the article service owns storage, selection, scheduling, outcome persistence and reconciliation. Requests go only to `*.myshopify.com`, `www.wixapis.com` and `api.webflow.com` through a shared transport with bounded responses, no redirects and fixed, credential-free messages. A confirmed 4xx rejection is retryable; network loss, 5xx, unreadable receipts and partial GraphQL data are `unknown` and are never resent automatically. Credentials are encrypted with the existing token cipher. All scheduling is local dispatch; provider-native scheduling is not used so one publication never has two schedulers.

| Provider | Connection and setup | Create / update | Uncertain outcome |
| --- | --- | --- | --- |
| Shopify (Admin GraphQL `2026-10`) | Shop OAuth with HMAC-verified, provider- and workspace-bound state; expiring offline token rotated under a row lock; choose blog and default author | `articleCreate`/`articleUpdate`: title, rendered body, summary, author, handle, tags, featured image and alt, draft vs published | Check article and blog IDs, title, HTML, visibility, author, summary and any selected handle, tags and image |
| Wix (Blog v3) | External app install; `signedInstance` verified with the app secret; per-call instance tokens; choose a site member as author | Draft created and checkpointed before a separate publish, so draft and live post IDs are both kept and a retry publishes the same draft; Ricos content, excerpt, slug, hero image; explicit `UPDATE` vs `UPDATE_PUBLISH` | Check draft ID, member, title, excerpt, ordered Ricos nodes, status and any selected slug and hero image |
| Webflow (Data API v2) | OAuth; a multi-site grant waits encrypted on the single-use state until one site is chosen; explicit collection field mapping (body rich text, optional summary and image) validated against the schema and required fields | Staged draft item vs live item; updates address the same collection and item; invalid files fail instead of being skipped | Check staged or live item ID, name, slug, HTML and mapped summary and image when sent |

## Recovery after a lost response

WordPress checks the raw excerpt alongside the selected title, HTML, publication state and requested site options. Shopify and Webflow compare HTML structure, link destinations, images, word boundaries and preformatted code. Wix checks rich content including decorations, link targets and images. Reconciliation tolerates generated node IDs and ordinary HTML indentation. A provider that rewrites asset URLs or removes requested fields may still require manual investigation. Confirm those transformations on authorized accounts before changing matching rules.

Competing reviews can read the provider concurrently. Only one can transition the same unknown publication to success. A competing reviewer gets a conflict and must refresh publication history. A mismatch leaves the publication unresolved and does not send a new write.

Provider limits are checked at selection and again before execution: Wix rejects inline code (Ricos has no equivalent) and titles over 200 characters, Webflow rejects code blocks (its rich text drops them), Shopify limits titles to 255 characters. Changing a Webflow collection is refused once items exist in the previous one.

Not yet implemented: remote delete/unpublish, Wix categories/tags and SEO fields, Webflow reference fields and locales, Shopify metafields, provider media upload (images are referenced by public workspace URLs), provider-native scheduling. Live installation and publishing against real provider accounts have not run; unit tests use recorded responses.

## Deferred release gates

Hosted article creation and CMS/publication mutations are explicitly gated until the account quota integration covers authored articles and canonical CMS connections. An active personal subscription alone does not bypass this gate. Community installations can use the implemented flow. The gate must open only after shared monthly-content and account-capacity accounting has acceptance evidence.

Provider-side media upload, publication approval UI, additional CMS providers, live identity/provider acceptance and a guarded Workers egress adapter remain separate work. Article images reference already-owned ready image assets. Existing subscription, workspace and live membership checks remain authoritative; this slice does not activate unfunded agency billing accounts.

`GET /v1/workspaces/{workspaceId}/articles` returns up to 100 articles in descending order of last edit. Pass the opaque `nextCursor` back to the same workspace until it is null. Use `query: { cursor: nextCursor }` with the JavaScript SDK or `articles_list(workspace_id=workspace_id, cursor=next_cursor)` with Python. An edit can move an article ahead of the current page. Refresh the first page to see recent edits.

## Local verification

The candidate passed all 38 repository typecheck tasks before final gate changes; affected API/service/app checks are repeated after those changes. The disposable Postgres suite passed 87 service tests, including 10 new article acceptance cases, then gained an explicit hosted gate case. Twenty-three outbound transport tests cover public-address pinning, TLS hostname options and rejected private/reserved DNS answers. Two HTTP tests verify authentication, typed errors, revision conflicts and unavailable/unsafe connections. Ten desktop/mobile-dark browser cases exercise the real authoring, selection, cancellation, conflict, connection and retry UI. No provider OAuth, publishing, DNS or email side effects ran.

### Article pagination verification · 2026-12-13

At `a0283e63`, desktop and mobile users could not select the 101st draft. A recovery ID entered for one uncertain publication also appeared in another. The regressions now cover both cases, typing while the first page refreshes after save, and receipt updates while viewing another page. PostgreSQL tests cover equal timestamps, a one-microsecond difference, an edited boundary, workspace isolation and empty pages.

Local verification on Node 24 and disposable PostgreSQL 18 passed 768 unit tests, 355 integration tests and 278 Chromium cases with eight skips. Both packed SDKs, affected type checks, the connection boundary, lint and the Next build with example settings passed. Local workerd logged loopback warnings. Provider calls used fixtures.

The generic navigation benchmark used Chromium 153 at 1280 × 720, fourfold CPU slowdown, 150 ms fixture latency and ten runs per flow. Requests stayed at 91, long tasks went from 43 to 45, and decoded JavaScript grew by 1,369 bytes. The slowest median went from 493.5 to 501.5 ms. The benchmark missed the 30% speedup target and does not measure the article editor or production latency.

### CLI and MCP walkthrough

Use a workspace with CMS enabled and an existing site connection. The CLI accepts the same request JSON as the HTTP API. Replace the sample IDs and keys with values for your own operation. The following creates a local draft.

```sh
delulu --json article sites
delulu --json article create --file - <<'JSON'
{
  "idempotencyKey": "launch-draft-001",
  "content": {
    "title": "Launch notes",
    "document": {
      "version": 1,
      "blocks": [{"type":"paragraph","children":[{"type":"text","text":"We are ready."}]}]
    }
  }
}
JSON
delulu --json article list
```

Use `article list --cursor "$NEXT_CURSOR"` to continue. Inspect the saved article with `article get "$ARTICLE_ID"`. To edit, supply the full content and current `expectedVersion` in a file to `article save "$ARTICLE_ID" --file edit.json`.

For an authorized delivery, `article publish "$ARTICLE_ID" --file publication.json` queues a provider operation. The following example would schedule a remote WordPress draft. Choose a future time and check the exact connection, version and visibility before sending.

```json
{
  "expectedVersion": 1,
  "connectionId": "replace-with-site-id",
  "operation": "create",
  "options": {"status": "draft"},
  "scheduledAt": "2030-05-01T12:00:00Z",
  "idempotencyKey": "launch-wordpress-001"
}
```

Read the publication status with `article get`. Replaying the same request after a lost response returns its existing receipt even after the scheduled time. A changed request with the same key conflicts. An unknown outcome requires inspection of the destination. Use `article reconcile "$ARTICLE_ID" "$PUBLICATION_ID" "$REMOTE_ID"` to verify a match.

The [tool guide](../../skills/manage-social-publishing/SKILL.md#cms-articles) maps these operations to MCP. Site discovery needs `accounts:read`, article reads need `posts:read`, and article mutations need `posts:write`. The service also checks current workspace permissions. Neither interface grants additional site privileges.
