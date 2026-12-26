# Integration delivery queue

Planning snapshot for 2026-12-12 at main `77e67a55`. This is a work plan. A registered publisher, passing fixture or open PR alone cannot establish production availability.

The release test is that a developer can onboard a client, connect a destination, upload media, schedule an approved revision, recover its receipt, retrieve metrics and manage an explicitly authorized campaign. The same project can offer that journey under its own brand. Preserve existing individual workspaces.

## 0. Finish the open work

Capture current branch heads, review threads and required checks again before acting. Preserve the original integration workspace if located. Capture its tracked changes and untracked source privately, exclude credentials and data, and verify a clean restore against its base `030bc193`. Compare recovered files with main and every open branch. The handoff alone cannot reconstruct the code. If recovery fails, record missing deliverables, continue independent PRs and rebuild only verified gaps.

| PR at planning time | Required outcome |
| --- | --- |
| [270](https://github.com/opcodehq/delulu/pull/270) · conflicting browser fixtures | Compare the date, sharing and origin checks against main. Port any missing assertion. Close as superseded with evidence if already covered. |
| [290](https://github.com/opcodehq/delulu/pull/290) · migration guard | Test duplicate IDs and wrong applied names before schema work, concurrent runners, normal upgrades and older binaries. Rejecting a mismatch still leaves the histories to reconcile. |
| [281](https://github.com/opcodehq/delulu/pull/281) · thread recovery | Preserve accepted segments across rejection, restart and retry. Assert each accepted segment is sent once. |
| [283](https://github.com/opcodehq/delulu/pull/283) · Threads | Verify image and video ordering, invalid combinations, partial processing and final receipt after rebasing on recovery fixes. |
| [289](https://github.com/opcodehq/delulu/pull/289) · JS/TS SDK | Recheck the changed head against six open threads. Test credential cancellation, open/empty object typing, group publication, nested immutability, empty decoder output and stalled streams. Install the packed artifact outside the monorepo. Keep registry publication separate. |
| [280](https://github.com/opcodehq/delulu/pull/280) · Google Business Profile | Reconcile any recovered location selection and STANDARD receipts with PR event, offer and UI work. Test reconnect, location changes, dates and interrupted publication. |
| [284](https://github.com/opcodehq/delulu/pull/284) · Telegram | Resolve migration history first. Check bot permissions, channel identity, albums and partial delivery. |
| [285](https://github.com/opcodehq/delulu/pull/285) · branded notices | Stacked on 284. Rebase after it lands. Reproduce the reported supportEmail payload mismatch in both browser projects, verify omitted vs cleared values, sender isolation and invitation links. Keep this limited to transactional mail. |

**Database decision.** Main ends at 0044. PRs 284 and 285 use 0045 and 0046 for channels and support email. Drafts 314 and 315 propose 0047 and 0048 for provider constraints. All four numbers are provisional pending reconciliation. The handoff reports advertising and OAuth using the same IDs in an applied series through 0058. Inspect retained local, staging and production journal IDs, names and corresponding schema evidence with authorized read access. If only one history has been applied, preserve it and append unapplied work. If both exist, design and test a forward upgrade for each starting state before combining them. Never infer the history from the greatest ID. Test fresh, 0044, both divergent histories and reruns on disposable copies. Hold affected merges while evidence is missing.

With authorized read access, run `pnpm pg:migrate:status` against the intended database using the migration runner’s search path. Record the checkout and reported journal schema. The command reads a consistent snapshot. It exits unsuccessfully if the journal is missing or inaccessible, a known migration is missing below the head, a name differs, IDs repeat or the checkout cannot identify a recorded migration. A newer journal can be valid for another checkout. Investigate each unknown ID against its original files. A matching journal only establishes the recorded IDs and names.

Use the [read-only evidence query](migration-evidence.sql) in a fresh, authorized session with the migration runner’s search path. Keep each environment’s journal, column inventory, constraints and index definitions together privately. Compare the full ordered list with the original SQL files and check that the corresponding schema changes exist. A missing journal, limited visibility or an unrecognized name needs investigation. Never create a journal to fill a gap. The query distinguished disposable 0044 and channel 0048 databases, including the Slack constraint, brand support address and valid, ready unique indexes for channel sends and edits. Compare partial index predicates with the migration SQL. Discard the entire snapshot on error, including when a journal policy would filter rows. Neither copy establishes the history of a deployed database.

**Filtered journals and incomplete SQL packages · 2026-12-14**

A restricted role on disposable PostgreSQL saw step 1 while a policy hid step 2. The upgrade runner accepted step 3. It now checks the locked journal for active row filtering before comparing history. A filtered role must stop even if its visible rows match. Inspect migration privileges with the database owner before continuing.

The packaged SQL loader and CI both reject an empty migration directory, missing intermediate steps, duplicate numbers and malformed SQL filenames. This protects a partial checkout but cannot establish which history was deployed or detect an omitted suffix without external evidence. The four channel migrations remain on hold.

**Migration journal gaps and index evidence · 2026-12-14**

On disposable PostgreSQL the runner applied step 3 over an unfamiliar step 2 when the loader supplied only steps 1 and 3. The locked comparison now rejects unknown IDs within the loaded range before later SQL runs. Older binaries can still return without changes when the only unknown entries follow their complete known history. The status command continues to flag every unknown ID.

Local verification covered ten lineage and upgrade cases. The evidence query distinguished 0044 from 0048 and failed when a temporary journal had a row security policy that would hide history. See `.context/lineage-*` for local results. Deployed journals and the reported 0058 history remain unverified.

**Two additional fixes before expanding coverage**

- In [publish-target](../../packages/worker/publish-target.ts), let the publisher interpret its saved state for a crash or a reported failure. Keep leases and receipts in the worker. Test TikTok polling after restart without a second create, terminal failure, inbox handoff, malformed state, unknown outcomes and YouTube resume. Require reconciliation when safety is uncertain.
- In the [MCP server](../../apps/mcp/src/index.ts), remove the single replaceable SSE transport. Keep stdio working. For shared hosting, bind each transport to an authenticated session and project, enforce scopes per call and clean up on disconnect. Test two concurrent clients, invalid session IDs, revoked access, reconnect and cancellation. Compare any recovered hosted implementation first.

The compiled Next server previously rewrote loopback MCP traffic through browser sessions until timeout. Only the MCP endpoint and two public OAuth discovery paths now skip browser middleware. The MCP handler still checks OAuth. Both discovery endpoints use the same runtime API configuration. A compiled-server check used local synthetic OAuth and API responses to verify metadata, uncached issuer outages, anonymous requests, stale sessions, simultaneous workspace grants and revocation without browser cookies. No deployed identity service was contacted.

Hosted MCP now rejects a stale `Mcp-Session-Id` after OAuth verification and before tool dispatch. The endpoint uses a fresh transport for each request. The [MCP transport recovery procedure](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports#session-management) lets clients initialize again without the header after HTTP 404. Local handler tests reproduced HTTP 200 on a stale request before the fix and now cover POST, GET, DELETE, unauthenticated requests and reconnect. Evidence in `.context/mcp-session-*` uses mock OAuth and downstream API responses. Local SSE continues to require its own stream ID.

Exit when each PR is merged or superseded with evidence, both reliability fixes have regression coverage, and affected migrations have verified upgrade paths. Keep blocked work visible and continue independent checks.

## 1. Publishing

Use the [format and operation matrix](launch-provider-acceptance.md) as requirements. Its original implementation notes predate the four CMS publishers. Recheck actual source before estimating work.

| Order | Destinations | Prove first |
| --- | --- | --- |
| 1A | Instagram, Facebook Pages, Threads, TikTok, YouTube | Media combinations, visibility and disclosure settings, processing, resumable uploads and final identity. Distinguish creator handoff from public delivery. |
| 1B | X, LinkedIn, Pinterest, Bluesky, Google Business Profile | Threads, member vs organization, board selection, identity/session renewal and location-specific operations. |
| 1C | Telegram, Discord, Slack | Outbound channel publishing, membership changes, mentions, attachments, permissions and durable message IDs. |
| 1D | WordPress, Shopify, Wix, Webflow | Verify existing connectors, target blog/site/collection, structured content, staged vs live state, update and removal. |
| 1E | Farcaster and Snapchat | Preserve and verify the existing Farcaster publisher. Add Snapchat Public Profile publishing where eligible. Track both separately from the original 17. |

For every row, prove connect, reconnect, select, validate, upload, save, reload, approve, schedule, cancel, execute and reconcile. Test partial success and revoked access. Track remote edit, delete, unpublish and native scheduling separately. Never create a replacement silently. Record an explicit restriction for every unavailable operation.

**Snapchat Spotlight · 2026-12-14.** The composer rejected 160 emoji as 320 characters. The counter, readiness check, scheduling service and publisher now count Unicode code points. The editor reports an invalid locale on the selected account. Scheduling reuses the workspace media lookup and checks the MP4 type, size and any supplied duration. The [optional Spotlight case](launch-provider-acceptance.md) verifies the Public Profile, locale and publication receipt. Local evidence under `.context/pin-validation-snap-*` includes offline manifest tests and disposable database coverage. Allowlisting, real delivery and moderation remain unverified.

**Farcaster · 2026-12-14.** The composer, review submission, scheduling service and publisher now check the same 320-byte and two-image limits. Drafts remain editable. The review dialog shows the selected channel or home feed. The CLI and MCP also support choosing, retaining and clearing the channel. The worker checks anonymous image access on the Delulu media host and avoids embedding expiring R2 signatures.

The [Farcaster verification cases](launch-provider-acceptance.md) remain opt-in. Local logs under `.context/pin-validation-cast-*` cover 1,589 unit tests, 569 integration tests on disposable PostgreSQL, 56 browser checks and 30 offline verification tests. The production test stayed disabled. Verify actual signer permissions, channel access and lasting image availability before launch.

**[Approval timing](../features/publication-approval.md) and worker recovery · 2026-12-14.** Direct submission and immediate publication now validate saved content. The reviewer sees each delivery time and must explicitly resolve missed slots. A past replacement time leaves the review pending. New jobs carry the selected revision through scheduling, approval, manual publication and retry. Workers ignore a stale revision on both dispatch and exhaustion. Older alarms without revision IDs still check the target due time. Drain those alarms before requiring revision IDs everywhere.

Local evidence in `.context/pin-validation-pinned-*` and `.context/pin-validation-review-timing-verified.log` covers 1,008 unit and offline checks, 284 service, 121 API and 163 worker integration cases, six typechecks, the worker import check and 50 desktop and mobile cases. The installed JS and Python clients each scheduled a reviewed post. An early worker call deferred, and two calls at the scheduled time invoked the simulated publisher once. Real alarms and provider delivery remain unverified.

**Business Profile and review safety · 2026-12-14.** The composer, submission service and publisher share summary and photo checks. Approvers can inspect the selected update, event or offer. The service now loads workspace media for Business Profile and Bluesky submissions, fixing a false rejection of valid Bluesky photos. Saving an editor draft no longer requests approval. Withdrawal returns the resolved review. Clearing a reviewed schedule without explicit immediate publication fails and preserves the selected revision.

Local evidence in `.context/pin-validation-gbp-*` covers 1,385 unit tests, 282 service and 160 worker integration tests, 84 desktop and mobile cases and 28 offline verification tests. Five typechecks and the worker import check passed. The [PV10 cases](launch-provider-acceptance.md) require authorized provider access. No live posts were created.

**Bluesky and account previews · 2026-12-14.** The editor displayed 300 emoji as 600 characters while the service scheduled a 301-character reply. The composer, review submission, scheduling and publisher now share the 300-grapheme and 3000-byte limits and validate media per segment. Incomplete drafts remain editable. The phone preview now follows the selected connection and displays each thread segment. A two-account test checks identity, order, focus, stale content and account request counts.

The [PV09 verification cases](launch-provider-acceptance.md) are opt-in. Offline evidence in `.context/pin-validation-sky-*` includes 25 verification tests, 1,384 unit tests, 281 service and 160 worker integration tests on disposable PostgreSQL, five typechecks, the worker import check and 50 desktop and mobile checks. The earlier account preview run passed 112 cases. No public records were created. Real delivery, permissions and media rendering remain unverified.

**Threads verification · 2026-12-14.** Five optional publishing cases now cover PV07. The default selection remains unchanged. Local checks in `.context/threads-manifest-*` include 19 offline manifest tests and 150 publish-target integration tests on disposable PostgreSQL. The production test stayed disabled. Follow [PV07](launch-provider-acceptance.md) for separately authorized verification.

## 2. Analytics

**Facebook, Pinterest and YouTube reports · 2026-12-14.** Facebook Page rankings follow cursors for up to ten pages to find ten distinct posts. An empty first page can still lead to a linked publishing receipt. Pinterest comparisons keep daily values inside the retention window and withhold incomplete totals and percentage changes. YouTube preserves report order for engagement ties and rejects conflicting metadata for a ranked video before updating the cache. Facebook and YouTube bypass older ranking samples. Pinterest keys include the cutoff for partially retained windows.

Mocked provider tests and disposable PostgreSQL cover pagination, cache reuse, denied reads and recovery after conflicting metadata. Local evidence is in `.context/fb-pages-*` and `.context/yt-ranking-*`. Live provider verification remains open.

**X and TikTok report pagination · 2026-12-14.** The X reader follows [timeline continuation tokens](https://docs.x.com/x-api/users/get-posts) across short or empty pages. It collects at most 100 unique posts in five requests per period and sends one [analytics request](https://docs.x.com/x-api/posts/get-post-analytics) for a nonempty sample. Overlapping IDs must agree on author, timestamp and text. Repeated tokens, conflicting posts and an unfinished sample at the page limit fail the report. A permission error during pagination prevents stale fallback. The field selection uses `post.fields` from the [X OpenAPI document](https://api.x.com/2/openapi.json).

TikTok counts each video once using the last observation on overlapping pages, including corrections to zero. A conflicting publication time fails the report. Local HTTP and PostgreSQL fixtures under `.context/x-pages-*` cover both readers. Neither feature flag was enabled for live accounts.

On 2026-12-14 the dashboard, CSV, CLI and both SDK report helpers rejected mismatched workspaces, accounts and reporting windows in local tests. Instagram and Pinterest expose the 90-day account history cutoff. Deleting a ranked LinkedIn post during a provider read now prevents cache writes and completion events. Local verification passed 1,203 unit tests, 568 database integration tests, 36 browser checks and installed JS and Python client checks. See `.context/pin-validation-analytics-final-*.log`. Provider comparisons still require authorized accounts.

Start with Instagram and the same published receipt used in 1A. Recover or implement YouTube, Threads, Pinterest, Facebook, LinkedIn, X, TikTok and Google Business next. Assess every remaining destination for available account, post and channel metrics. Keep operational delivery counts separate from provider metrics.

Expose metric definitions, units, time zones, periods, freshness, pagination, backfill limits and missing-data reasons in API and dashboard. Test real zero vs unavailable, duplicate pages, rate limits, token expiry and late corrections. Compare an authorized sample with provider reporting before claiming live accuracy. Add exports and scoped completion events.

## 3. Advertising and measurement

1. Begin with Google Ads and Meta. Separate advertising grants from social publishing. Verify direct and manager account selection. Recover Google consent work. For Meta finish paginated discovery, atomic selection/grant/receipt persistence, safe completed status, expiry, cancellation and proof-bound browser recovery before exposing public operations.
2. Deliver read-only account, campaign, ad group or ad set, creative, ad and spend reports. Preserve currency, attribution windows and provider-specific fields. Verify account boundaries, revoked grants and reporting totals.
3. Add preview, targeting validation, paused campaign creation, budget caps, explicit spend authorization, activation, pause, audit and reconciliation. Bind approval to the exact account, revision, currency and limit. Test changed budgets, duplicate submissions and lost acknowledgements without live spend.
4. Add eligible boosts, consent-aware conversion events, deduplication, delivery diagnostics and attribution. Then address audiences, leads, experiments and bounded rules from the [broader inventory](platform-capability-roadmap.md#ads-conversions-and-measurement).
5. Repeat read-first acceptance for TikTok, LinkedIn, Pinterest, X and Snapchat, then Microsoft, Reddit, Amazon, Apple Ads, The Trade Desk and OpenAI Ads. Verify each program's third-party access before committing delivery dates. Track partner-only or unavailable operations explicitly.

## 4. Hosted white-labeling

Follow the [white-label requirements](white-label-delivery.md). Finish custom domain ownership, TLS, sign-in and callback routing, branded onboarding, invitations, review links, errors, billing returns, revocation and fallback. Support platform-managed and eligible agency-owned applications with pinned revisions. Display actual provider consent identity. Test two agencies and an individual across domains, cache, files, redirects, roles, quotas and billing. Domain removal must invalidate prior routing safely.

## 5. Developer platform release

**Reading a selected delivery · 2026-12-14.** [MCP](../../apps/docs/content/docs/mcp/tools.mdx#get_delivery) and the [CLI](../../apps/docs/content/docs/cli/commands.mdx) now use the JavaScript SDK's selection logic. The Python wheel mirrors it. Callers can read one receipt with `posts:read` and separately request the matching seven-day metrics with `stats:read`. Replaced revisions fail before reporting. If multiple rows claim the target or remote ID, callers still get the receipt and metrics stay unavailable.

The [installed SDK scenario](../TESTING.md#javascript-sdk) exercises the compiled CLI and hosted MCP against a local API and OAuth issuer after a synthetic Threads delivery. An external process requests a foreign workspace, retrieves the authorized receipt and metrics, then loses access after token revocation. The test issuer uses a simulated user session. The hosted handler runs on loopback without a deployed Next server. No provider, app approval or production token is involved. Local evidence lives under `.context/delivery-selection-*`.

On 2026-12-14 local and hosted MCP tests reproduced a mismatched analytics response reaching tool content. Both now use the same selection check as the dashboard and CLI. Local verification passed the compiled MCP build, 27 MCP tests and 285 app tests including a hosted request that recovers on the next matching response. See `.context/pin-validation-stats-*.log`. The hosted handler ran locally with a simulated API and issuer.

Build the public contract alongside each feature. Use the existing typed contract, services and storage. Classify public, project-authorized and internal operations explicitly. Generate OpenAPI, JS/TS and Python SDKs and eligible MCP tools. Test CLI workflows against the same behavior. Reject unclassified operations and accidental internal exposure in CI.

Complete scoped keys, delegated OAuth, rotation, revocation, quotas, request IDs, structured errors, idempotent writes, pagination and versioning. Deliver signed webhooks with retry, replay, deduplication and delivery logs. Provide test projects, runnable examples, changelog and migration guidance. Verify a clean external app can complete the release journey with packed clients and hosted MCP without private imports or privileged dashboard credentials.

## Access work starts during phase 0

Use the [provider access register](provider-access.md). Prepare evidence while engineering proceeds. Hold only the affected operation when an external decision is pending. Keep approval, implementation and live verification separate.

## Evidence and deferred scope

Follow [local verification](../TESTING.md). Add failing regressions before fixes, then run affected tests, typechecks, boundary checks, lint, disposable PostgreSQL and desktop/mobile browser tests where applicable. Record commit, environment, evidence and outstanding failures per capability. Run a production build with valid configuration. Real OAuth, staging, publishing, application submissions, registry releases and ad spend require separate authorization.

After the core release, schedule commerce, CRM, creator tools, voice, messaging and broader automations. Leave customer email, calendars, cloud files, and especially a unified comment, reply or DM inbox for the final backlog. Existing scheduling, transactional invitations and publishing status events remain in scope.

## Verification record · 2026-12-12

The work below is on review branches. None of these results confirms live provider access. Production deployment runs on pushes to main under [the infrastructure workflow](../../.github/workflows/deploy-infra.yml). Hold those pushes for deployment authorization.

| Change | Evidence | Remaining work |
| --- | --- | --- |
| 270, 281, 283 | 270 closed as superseded. 283 at `f7cad382` incorporates the original 281. Include the subsequent X media changes before release. Segment retries and mixed carousel ordering exercised locally. | Confirm the final merge base and live account eligibility. |
| 289, 290 | SDK at `a7df33c1` passed external package installation. Migration guard at `6bde3989` passed 15 integration and 15 unit tests. It rejects missing known steps below the journal head. | Regenerate the SDK after the integration contracts land. Guard tests do not resolve the divergent 0045 histories. |
| 284, 285 | Telegram and support-email changes tested together on disposable PostgreSQL. Browser coverage includes explicit clearing of a saved address at `ade5e830`. | Obtain journal and schema evidence before merging. The original workspace snapshot remains unavailable. |
| 291, 293, 280 | Local SSE isolation and tool cancellation at `1916c464`, TikTok worker recovery at `c5cfcce7`, Google Business processing and receipt recovery at `0ca0d8f8`. After integrating 305 and the Pinterest changes from 293, 280 passed 218 provider, 32 worker and eight composer checks at `0e15bce2`. | Check live grants and recovery using authorized accounts. |
| 294, 295, 296, 297 | Time zone assertions at `df869cb4`, Instagram mixed media at `7e056e97`, Story delivery at `c1414655`, Facebook audience and receipt safety at `38cdb9ef`. | Preserve both service validators and their tests during integration. Confirm live account eligibility. Facebook Page Stories remain open. |
| 298, 299 | Repeatable checkout fixture at `cadeae16`. Signed Instagram automation opt-in at `4ebb108f` with dashboard, CLI, MCP and SDK coverage. | Existing automation users must request `includeAutomations` on reconnect. Verify granted scopes with a test account. |
| 300, 301 | Hosted MCP and workspace visibility at `97619c6b` passed two hosted handler tests, six local MCP tests, a production Next build and compiled stdio discovery of 16 tools. OAuth family revocation at `be2af065` passed API and service checks. | Older access tokens without a family ID require one refresh. Verify hosted transport and revocation together on an authorized deployment. |
| 302 | Reel recovery at `848f0f26` includes 293 and 297. 141 connection tests and 26 worker database tests passed. A lost acknowledgement resumes by polling the original video. | A crash after saving the video ID but before sending finish may require reconciliation. Confirm status semantics on a reviewer Page. |
| 303, 304 | YouTube upload recovery at `b935dbfb` and authored metadata at `1727a733`. Six composer browser tests passed. Saved video IDs bypass repeat upload. | No forced Shorts tag, category or language. Unsupported age restriction blocks delivery. Confirm final visibility and eligibility after processing. |
| 305 | Publishing consent at `484fb6f5` passed 122 provider tests. | On reconnect, require offline credentials. Keep the shared Google OAuth helpers from 280 and check the refresh grant before storing credentials. |
| 306 | Page links at `70431fcb` passed eight composer browser checks, seven shared URL codec checks and provider and service tests. | Supports a message with a destination URL. Media and links cannot share a Page target. Verify the rendered preview on an authorized Page. |
| 307, 308 | Pinterest token exchange and configuration checks at `aac1a465`. Video Pins at `a5ded184` stream the signed upload and resume by media ID. The worker uses a connection lock when refreshing. | Reconnect accounts missing account or Pin read access. Verify upload, processing, cover and final link on a reviewer board. A lost create needs reconciliation. |
| 309 | Bluesky publishing at `65849093` retains the thread root and parent, saves confirmed records, resolves mentions and preserves attachment alt text. | 310 merged into 309. Reply disabling is rejected. See the later Bluesky updates for quotes, languages and link cards. |
| 310 | Bluesky OAuth at `b51eb6fa` serves client metadata, verifies encrypted pending state and uses the resolved personal data server for proof-bound requests. Token rotation uses the existing connection lock. | Bluesky-hosted accounts only. Reconnect legacy accounts. Confirm production metadata, proof challenges, provider revocation and media delivery. |
| 311 | Transfer isolation at `2d07339a` keeps pending credentials encrypted and separate until ownership changes. A source row change invalidates the grant. | Pending OAuth confirmations from an earlier deployment need fresh authorization. Test region changes and temporary storage outages. |
| 312 | X media at `e522d918` validates thread attachments and checks the description receipt against the uploaded media ID before posting. | Check live rendering, account entitlements, polls and reply targets. |
| 313 | LinkedIn at `8745339d` applies member visibility and per-image descriptions, blocks restricted Page sends and treats missing receipts as unknown. | Check live member and Page permissions. Verify document titles, polls and video thumbnails separately. |
| 314 | Discord at `2e1e8dc0` adds incoming webhook credentials, channel verification, scheduled text and multipart file sends, mention suppression and edits. | Draft. Hold proposed 0047. Check webhook moves, revoked access and real delivery. Bot installation, forum posts, polls and announcement crossposting remain open. |
| 315 | Slack at `181b666f` adds existing bot installations, membership verification, formatted posts, thread replies, edits and private file upload followed by a single share. | Draft. Hold proposed 0048. Hosted OAuth and reviewer-channel checks remain open. File receipts cannot be used as thread parents. |
| 316 | WordPress at `f2584630` adds author and featured media IDs, terms and slug selection. A receipt mismatch stays unresolved. 18 database and 14 desktop and mobile article tests passed. | Supply an existing media ID. Test site roles, media and taxonomy permissions on a reviewer site. |
| 317 | CMS verification at `17b4fe73` validates Shopify blog identity, current Webflow visibility and Wix draft and live IDs. 70 adapter and 18 database tests passed. | Test against reviewer sites. Remote removal is still separate. |
| 318 | Farcaster at `f36ba02e` replaces the inactive connect screen with an approved Neynar signer flow. 113 provider tests, ten database lifecycle tests, 207 app tests and four browser checks passed. | Existing credentials require reconnection. Hosted enrollment, automatic revocation, cross-workspace transfer and live testing remain open. |
| 319 | Publishing choices at `4136a7f7` expose Bluesky and Pinterest in onboarding and Connected Accounts. 18 onboarding tests and two browser checks passed. | Requires 307 and 310 plus valid deployment settings. Confirm reviewer consent flows. |
| 320 | Snapchat Spotlight at `9b7e4a99` adds profile consent, identity recheck, bounded encrypted upload, locale selection and checkpointed submission. The multipart test verifies recovered bytes. | Draft. Snap allowlisting and live verification pending. MP4 only, 280 MiB limit. Stories need separate receipt handling. |
| 321 | Insights at `6852ff4e` checks credentials on cached reads, splits Instagram requests into 30-day windows and matches recent media to current published targets. 114 API tests, nine database tests and two desktop and mobile chart checks passed locally. | Refresh credentials before capturing the cache revision when adding rotating adapters. Provider metric coverage and accuracy remain separate. |

Local verification used Node 24, pnpm 10.8, PostgreSQL 18 and Chromium. Through 301 the combined run passed 196 browser tests with eight skips, 204 connection tests, 196 service integration tests, 30 worker tests, 65 API tests, 47 CLI tests, seven MCP tests and 32 SDK tests. After the 297 and 300 follow-ups, the combined MCP build, client, MCP, hosted handler and service suites passed again. The OpenNext landing build passed locally through 296 with self-host test configuration and analytics disabled. Recheck landing builds on 280, 285 and 295 after branch updates. Use Cloudflare logs to diagnose any remaining failures.

The local verification branch contains temporary merges and generated SDK updates. Keep it out of the release history. Preserve both feature flags when integrating Google Business and Telegram. Regenerate and check the SDK against Google Business, Telegram and branded notices together. The combined packed SDK exposed 91 operations in local checks.

After integrating 302–305 locally, 240 provider and 32 SDK tests passed. Through 304, 197 service integration tests, 32 worker tests and eight composer checks passed. The externally installed SDK covered 91 operations after regeneration. Preserve all four recovery checks (TikTok, YouTube, Facebook and Google Business) and the delivery validators when reconciling branches. Regenerate the public schema after adding the YouTube disclosure.

## Integration order after release clearance

Recheck all heads and bases before merging. Each arrow means that the change on the left must be present when verifying the one on the right. Retarget stacked PRs after their base lands. Some dependencies are included as branch merges. Check ancestry before applying changes a second time.

- Start with 290 and 294. The checkout fixture from 298 is now in 291 via 301. Keep 284 → 285 → 314 → 315 on hold until both database histories are accounted for.
- Verify 280 and 283 together before releasing either. The former includes Google authorization and the Pinterest grants needed by the latter. The latter carries recovery from 293, including the original thread work and the X media update. Keep the Google offline credential and channel identity checks, Pinterest video support and photo-only Google Business limits.
- Integrate 297 with its Reel recovery and Page links. Preserve account selection in the Page and Google Business settings dialogs and all recovery tests, including malformed state and expired leases.
- When integrating 299 and 310 preserve Instagram automation consent, issuer and token cipher fields. Combine 311 with the existing API test workspace imports.
- Apply 316 → 317 and 311 → 318. Preserve both the Instagram and Farcaster browser handlers and both Google Business and Farcaster exports. Apply 319 after 307 and 310. Extend the shared OAuth choices with the separate Farcaster form and the gated Google Business option in Connected Accounts.
- Apply 320 after 311 and combine the Snapchat admin flag with the existing Google Business and channel flags. Preserve the Facebook and Pinterest fixture paths. Confirm ten OAuth choices matching the browser test filter for an admin after 319, plus Farcaster and Google Business. Regenerate the SDK target settings. Apply 321 before expanding analytics.
- Keep 300 and 301 with 291 for delegated access coverage. Verify workspace isolation after revocation and rotation.
- Apply 289 → 299 and regenerate the SDK against every accepted contract change, including 304 and 306. Test from an external install. Keep registry publication separate.

Local verification through 306 passed 244 connection tests, 197 service integration tests, ten composer checks and external installation of the regenerated 91-operation SDK. This verification used manual conflict resolutions on a disposable branch. Repeat it on the actual release candidate.

Through 309, local checks passed 286 provider tests, 34 PostgreSQL worker tests, ten composer rule tests, Worker import boundaries and app, connections and worker typechecks. Desktop and mobile coverage passed 12 composer and Pinterest checks together through 308 before the final refresh fix. The Bluesky branch passed six composer smoke checks separately. These browser tests cover editing and saved destinations. They do not exercise real consent or upload.

Through 311 the combined checkout passed 66 API and 197 service integration tests plus API, services and connections typechecks. With 312 it passed 293 connection tests, the connection typecheck and Worker import checks. The Worker bundle dry run passed on 310. No live credentials were used.

Through 313 the combined checkout passed 295 provider tests. Channel checks through 315 passed 13 adapter tests, 13 PostgreSQL channel tests and 12 desktop and mobile browser tests. A fresh database reached 0047 and upgraded to 0048. A separate combined checkout upgraded from 0046 through both constraint changes. These checks cover only the channel history. After 315 the combined suite passed 66 API tests and 199 service integration tests. The regenerated SDK passed 32 tests and an external install with 93 operations. Regenerate after accepting both channel contracts.

Through 318 the combined checkout passed 299 provider tests, 201 service integration tests, 66 API tests and an external install of the regenerated 94-operation SDK. The combined app typecheck and four desktop and mobile account checks passed through 319. After the Pinterest configuration and Farcaster test updates, 305 provider tests and 218 app tests passed together.

Through 320 the combined checkout passed 312 provider tests, 219 app tests, 202 service integration tests, eight account and editor browser checks and external installation of the regenerated 94-operation SDK. Through 321 it passed 203 service and 66 API integration tests. These runs used local PostgreSQL and provider fixtures. No live approval, delivery or reporting was verified.

### Feature branch merges · 2026-12-12

Sixteen child PRs merged into their parent branches. The parent branches still require release review. In the earlier integration order, treat each merged child as part of its parent.

| Parent | Merged changes |
| --- | --- |
| 281 | 312 X media |
| 283 | 295 Instagram mixed carousels, including 296 Stories |
| 289 | 299 explicit Instagram automation consent |
| 291 | 300 hosted MCP session binding |
| 293 | 303 YouTube recovery, 304 metadata, 308 Pinterest video, 309 Bluesky recovery, 310 Bluesky OAuth and 319 account choices |
| 297 | 302 Facebook Reel recovery, including 306 Page links |
| 305 | 307 Pinterest authorization |
| 311 | 318 Farcaster |
| 316 | 317 CMS receipt validation |

Queued CI checks on several branches failed before test execution when GitHub could no longer restore the install saved by setup. Commit `8b54d1e0` restores the same commit-specific cache and runs a frozen install on a miss. Keep every validation job enabled. Confirm the complete check suite on the accepted heads.

Instagram reporting uses completed UTC days. The existing impressions field carries views. Missing metrics and percentage changes without a nonzero baseline are nullable. A 90-day request omits the previous comparison outside the reporting horizon. Weekly reach is the average of daily values. Multi-window unique reach stays unavailable. Recent posts use lifetime interactions, independently of the date selector. Local receipt links require one unambiguous published target on the same connection and workspace. Resolve links again on cached reads. Regenerate the SDK before release. The combined package passed 32 tests and external installation with 94 operations. Provider comparison, exports and completion events remain open.

The upload transition at `76084a9b` retains a single preview when the server assigns the media ID. Both browser projects reproduced two controls before the fix and one afterward. When 284 joins 311, preserve the region-scoped assertion and the upload transition check together. The combined checkout passed 314 provider, 34 worker, 16 browser, 203 service, 66 API and 15 database integration or fixture tests, plus nine local MCP and two hosted MCP tests. The MCP cancellation tests use the same request ID on simultaneous clients. Closing one stream or cancelling its tool stops only its downstream call.

### Follow-up verification · 2026-12-12

| Review branch | Evidence |
| --- | --- |
| 280 | The complete 305 head `19ae2fe7` is an ancestor of `0e15bce2`. Closed 305 as superseded. The shared Google helper checks every requested scope and the YouTube callback still requires offline access. |
| 283 | Includes the full 293 head `c7654c8b` and the merge of 281 at `19fe6cfd`. Closed 293 as superseded. The exact merge passed 210 provider and 30 PostgreSQL worker tests, both typechecks and the Worker import check. |
| 301 | Includes 298 at `3e6581d9`. The checkout fixture collision reproduced before integration. All 62 API checks passed twice against the same disposable database afterward. Access and introspection reject both generations of credentials after refresh reuse. |
| 291 with 301 | The merge at `41cadfea` matched the tested tree `5c2542fc` and passed 63 API, eight OAuth, eight local MCP and two hosted MCP tests, the MCP build and four typechecks. |

Instagram checkpoints retain ordered container IDs, processing progress and the confirmed receipt. A lost acknowledgement at publication requires reconciliation. The first worker fixture missed two read mocks because the packages resolved different Axios copies. Instagram rejected the synthetic credentials. The worker integration suite now shares Axios and fails on unmocked HTTP. No live post was attempted.

The composer, scheduling service and worker now enforce the same thread capability. Drafts can retain extra segments. Only X, Threads and Bluesky accept them for delivery. The combined verification checkout passed 323 provider, 38 worker, 203 service, 66 HTTP API and 223 app tests plus 18 desktop and mobile checks. These counts overlap with the focused runs above.

The Google Business branch at `ae869534` integrates 283 with 280. It preserves the Google Business flag, the shared publishing choices, the provider-specific recovery handlers and validation for each selected destination. Verification passed 287 provider, 36 worker, 183 service, 63 API, 215 app and 16 browser checks. The repeated checkout test required the isolated identifiers from 298 here too.

The Facebook branch at `e3bfe2a2` integrates 297 with that Google Business head. Both Threads and Instagram reproduced missing controls when a carousel began with a video. The editor now shows every attachment, preserves thread controls and offers another upload alongside the thumbnail picker for a single Reel. Verification passed 306 provider, 38 worker, 184 service, 63 API, 219 app and 18 browser checks. The combined verification checkout also retained the stable upload preview from 311.

### SDK integration verification · 2026-12-13

PR 283 includes 280, 297 and 289 at `e6fb26e4`. The full 311 history is in 289. The CLI matches the signed Instagram authorization receipt across account listings. A pending transfer retains the optional automation grant and waits for the ownership change before requesting a webhook subscription.

| Review | Checked result |
| --- | --- |
| 291 at `7ce6f05c` | MCP checks account write access for each connection while keeping the optional Instagram grant off by default. Nine local MCP, two hosted MCP, eight OAuth and 65 API tests passed. |
| 316 at `572a6125` | A consumer compile reproduced the missing WordPress author and featured media options. Regenerating the SDK fixed it. All 14 article browser checks passed. |
| 321 at `c4d34b36` | The SDK now accepts unavailable reach and percentage changes, missing metric reasons and post receipts. Both analytics browser checks passed. |
| 320 at `206ac374` | The draft preserves all publishing choices and keeps Snapchat admin-only. All 18 browser checks passed. Allowlisting and reviewer access remain open. |
| 285 at `f9133448` | A shared checkout ID reproduced a conflict on repeated runs. Both runs passed all seven affected API checks after isolating provider IDs. The migration hold remains. |

The local tree `b06047ab` combines 291, 316 and 321 with 283 through the SDK merge. It passed 190 service, 65 API, 222 app, nine MCP and 32 SDK tests. The externally installed package verified 78 operations. The desktop and mobile suite passed 44 checks and skipped two desktop-only scenarios on mobile. App, service, API and SDK typechecks passed. This tree excludes the channel migrations and Snapchat.

### Publishing and reporting verification · 2026-12-13

PR 283 at `a6eef639` incorporates 291, 316, 321, 313 and 294. Scheduling tests cover UTC and Asia/Kolkata. YouTube reporting requests optional consent and exposes completed Pacific days, incomplete periods and the video ranking window through the API, dashboard, SDK, CLI and MCP. Instagram reuses lifetime post metrics across reporting windows. Existing YouTube connections need to reconnect to grant reporting access.

Local checks used disposable PostgreSQL through migration 0044 and synthetic provider responses. The run passed 320 connection, 186 service unit, 192 service integration, 129 API unit, 66 API integration, 224 app, 10 MCP, 49 CLI and 32 SDK tests. The packed SDK passed external JavaScript and TypeScript checks for 78 operations. Analytics, scheduling and navigation passed 42 desktop and mobile cases with two skipped. Typechecks and the Workers import boundary passed.

Keep the migration guard separately releasable. The four stacked migration branches still need retained journal evidence. Snapchat remains a draft pending allowlist evidence. Provider grants, production releases and reporting parity against live accounts remain unverified.

### Location and video reporting · 2026-12-13

PR 283 now includes the migration guard from 290. The independent guard branch remains at `6bde3989`. The integration branch still ends at migration 0044. The channel migrations remain on hold pending journal evidence. The 320 rehearsal against `e3a85a29` passed 334 provider tests, 46 insights unit tests, seven API database tests and 42 browser checks, with two mobile skips.

LinkedIn at `433e2dfe` verifies the member or organization and looks up the five most recent unambiguous workspace deliveries. X at `e3a85a29` samples up to 100 timeline posts per period. Google Business Profile at `73ff0458` reports daily location performance. Google retired local post insights. TikTok groups lifetime counters by public video publication date and leaves incomplete days unreported when it reaches the five-page limit. X reads, TikTok video list consent and LinkedIn member analytics consent default to disabled. See the [access register](provider-access.md) before enabling them.

Combined fixture verification passed 329 provider tests, 186 service unit and 194 service database tests, 178 API unit and 74 API database tests, 224 app, 10 MCP, 49 CLI and 32 SDK tests. The external SDK installation checked 78 operations. Browser coverage passed 58 cases with two desktop-only skips on mobile. Typechecks, changed-file lint, the documentation build and the Workers import check passed. These checks use synthetic provider data. Live access, comparison against provider reports and production release remain outstanding.

## Meta advertising consent · private verification

The [service](../../packages/services/src/meta-advertising-oauth.ts) defaults to reporting access. Requesting campaign management explicitly adds `ads_management` to `ads_read`. Each attempt binds the access mode, workspace, session user, browser proof and app revision. A lost exchange response requires a fresh attempt after uncertainty. Once the encrypted response is stored, resume verifies it without repeating the exchange. Loss of browser proof requires new consent. Never recover from the principal alone.

The schema ships in [migration 0050](../../packages/db/migrations/0050_meta_and_google_advertising.sql) with the Google tables. It creates new objects only. A database that still holds an earlier advertising schema fails and rolls back, so inspect its journal with `pnpm pg:migrate:status` before upgrading. Keep the private modules outside the service entry point and the public SDK.

- Run `pnpm --filter @delulu/services test:integration meta-advertising-oauth.test.ts` with a disposable database and `pnpm --filter @delulu/services test meta-advertising.test.ts` for the local HTTP exchange. Both use synthetic credentials.
- The [isolated HTTP group](../../packages/contracts/src/meta-advertising.ts) accepts POST requests to start, check status, resume, discover accounts, complete, cancel, list saved accounts and disconnect a saved account, plus a browser-only callback. The [handler tests](../../apps/api/test/meta-advertising.test.ts) use the real authentication middleware and PostgreSQL with simulated Clerk and Meta responses. Run `pnpm --filter @delulu/http-api test:integration meta-advertising.test.ts`.
- The [dashboard form](../../apps/app/features/advertising/meta-connect.tsx) runs only in the browser fixture. Run `pnpm --filter app test:browser meta-advertising.browser.ts` for desktop and mobile coverage of response loss, duplicate state, consent denial, missing proof and session changes. The browser scopes storage by workspace, user and session. The server verifies user, workspace and proof. A retry after an interrupted submission must reuse the same completion ID and account set.
- Owners and admins can review saved accounts in pages of 25, including expired authorizations and retired app revisions. These reflect the last recorded provider state. A disconnect must match both the account and its grant. It removes local access and deletes the encrypted credential when its last account is removed. It leaves Meta permissions and running campaigns untouched. A consent receipt records the original selection and cannot restore a disconnected account.
- After schema promotion, connect the authenticated dashboard and API routes, register the exact browser return URI, and check that callback parameters are excluded from ingress logs, analytics and referrers before enabling live consent. Keep the callback outside generated public clients. Classify each operation against its session requirement before updating SDK and MCP surfaces.
- Set `META_ADS_REDIRECT_URI` to offer the deployment's Facebook app. The first owner or admin to start consent installs it for that workspace, and a rotated secret replaces it. A workspace with a different app ID keeps its own. Enable `META_ADS_CLEANUP=true` for `retireMetaCredentials` to clear up to 100 abandoned attempts, 100 expired grant tokens and 100 expired unsubmitted campaign previews per run. Rotating an app revision clears its grant tokens immediately. Keep account history visible and require an active revision, an unexpired grant and a bound token before fetching reports. Confirm the app registration and granted scopes with an authorized test account. These controls remain private. Production campaign writes and spend remain disabled.

### Meta campaign preview · private verification

Only active management connections expose [Preview campaign](../../apps/app/features/advertising/meta-campaign-form.tsx). Enter a name, objective and lifetime budget in account currency minor units. Choose None alone or select applicable special categories and list two-letter country codes. Editing the form clears the result.

The [preview service](../../packages/services/src/meta-advertising-campaign.ts) verifies the subject, permissions, active account, ADVERTISE task, currency and time zone, then checks the grant again after validation. The server fixes the status to paused and requests [validation only](https://developers.facebook.com/docs/marketing-api/reference/ad-account/campaigns/). Only an explicit success response without extra fields is accepted. Verify the actual provider response with a separately authorized account before promotion.
### Meta paused campaign creation · private verification

After validation, the same owner or admin has 15 minutes to choose **Create paused campaign**. The service checks the current grant and account permissions and claims the exact saved revision in PostgreSQL before calling Meta. A changed budget, currency, objective, name, category or country requires another preview. A second request for a claimed revision returns the recorded state. The private handler is excluded from the deployed API. Ad sets, activation and spend remain disabled.

[Campaign history](../../apps/app/features/advertising/meta-campaign-history.tsx) lists submissions for the selected account and grant, newest first in pages of 25. A confirmed result describes the last [campaign readback](https://developers.facebook.com/docs/marketing-api/reference/ad-campaign-group/). It checks identity, account, name, objective, budget, buying and bid settings, special categories and countries, and both paused statuses. A missing response, a mismatch or a claim outstanding for 60 seconds leaves creation uncertain. **Check creation status** only reads the ID returned by Meta. If no ID was recorded, inspect Ads Manager before any new submission. Reconnecting replaces the grant and limits visible history to the new connection. A database constraint still blocks an identical unresolved submission for the same workspace and ad account across reconnects.

Run `pnpm --filter @delulu/http-api test:integration meta-advertising.test.ts` against a disposable database and `pnpm verify:browser meta-advertising.browser.ts` for the desktop and mobile recovery flow. Both simulate Meta. Check the actual creation receipt, paused readback and Ads Manager settings with separate authorization before enabling production access.

### Meta Ads reporting · private verification

The [report service](../../packages/services/src/meta-advertising-reports.ts) uses the selected workspace account and its exact grant. The browser defaults to the last seven complete calendar days in the account time zone. The reporting endpoints require an owner or admin session. The service verifies the current account, currency and time zone, checks access again before returning results and never follows provider pagination URLs.

- `POST /v1/workspaces/:workspaceId/advertising/meta/report` takes `accountId`, `grantId`, `level` (account, campaign, adset or ad), inclusive `since` and `until` dates, and an optional opaque cursor. [Insights](https://developers.facebook.com/docs/graph-api/reference/adaccount/insights/) returns spend in the reported currency, clicks, impressions and the provider attribution setting when available. Counts and spend stay strings. Missing values remain null. Each page contains at most 25 rows. A page of results is never treated as an account total.
- `POST /v1/workspaces/:workspaceId/advertising/meta/ads` reads [current ads and creative assignments](#meta-ad-settings--private-verification) for the selected account and grant. Omit report dates.
- `POST /v1/workspaces/:workspaceId/advertising/meta/ad-sets` reads [current ad set settings](#meta-ad-set-settings--private-verification) for the selected account and grant. Omit report dates.
- `POST /v1/workspaces/:workspaceId/advertising/meta/creatives` reads the [creative inventory](https://developers.facebook.com/docs/marketing-api/reference/ad-account/adcreatives/) with the same account and grant, plus an optional cursor. It returns current creative IDs, names, status and object types. A creative can appear across multiple ads. The inventory does not assign spend to it.
- Run the service, HTTP and browser commands above against the private fixtures. Verify real access separately. Compare account and campaign values, currency, date boundaries and attribution with Ads Manager for the same account, dates and reporting settings. Confirm a second page, a disabled account, provider-side revocation and a reconnect before release. Manager access, conversion metrics, asynchronous large reports and campaign changes remain open.

## Facebook Page Stories · local verification

The dashboard option **Publish as Story only**, CLI `--story`, MCP `create_post` with `story: true`, and the typed API target `{ "platform": "FACEBOOK", "values": { "privacy": "PUBLIC", "shareToStory": true } }` select Story delivery. Omit the flag for the existing feed and Reel behavior. Roll out the API and worker together before enabling new clients. Older binaries can ignore an unfamiliar setting.

Choose one ready workspace photo or vertical MP4 without a caption, Page link, alt text or custom cover. Scheduled delivery uses the local scheduler. The API and worker check stored format, image size and available video metadata. Unknown dimensions, duration, frame rate and codec still require provider validation. The [Meta Stories documentation](https://developers.facebook.com/documentation/video-api/page-stories-api) lists a 60-second limit under limitations. The implementation uses 3–60 seconds.

Each delivery stages fresh media. The worker saves the Page ID, media kind and upload ID before the final publish request. A restart looks for a published or archived Story matching the exact media on the same Page. It checks up to 100 results per poll and stops after 30 attempts. A missing match, lost checkpoint write or interrupted handoff can require manual reconciliation. Never treat the staged media ID as the post ID. After confirmation the worker makes one listing request with a two-second timeout. It saves a Facebook Story link only for a unique media match with the confirmed post ID. A failed or delayed listing leaves the receipt intact without a link. Story insights, remote editing, deletion and native scheduling remain unverified.

Run `pnpm --filter @delulu/connections test platforms/facebook/facebook.test.ts`, the post revisions and worker integration suites, and `pnpm --filter app test:browser composer.browser.ts facebook.browser.ts`. The tests simulate Meta, including lost responses and delayed visibility. Live OAuth, permissions, formats and delivery require separate authorized verification.

### Facebook Page media and CLI replay · 2026-12-14

The [CLI](../../apps/docs/content/docs/guides/publishing.mdx#describe-facebook-page-photos) accepts a shared description or one per attachment on create and edit. The local journal stores a hash of the ordered descriptions alongside the original operation fingerprint. A changed description or a supplied description on an older unverified operation requires the caller to inspect the previous result before intentionally using `--new`. The [publisher](../../packages/connections/src/platforms/facebook/publish.ts) preserves album order and sends each description on its [Page photo](https://developers.facebook.com/docs/graph-api/reference/page/photos/) upload. Invalid or duplicate IDs stop delivery before feed creation.

Photo batches recheck Page access. Reels and video Stories check access before starting a session and again before sending bytes. The source must return a complete response with an explicit positive length and no compression. [Worker tests](../../packages/worker/publish-target.integration.test.ts) simulate disconnection during the source read and during upload, and interruption after a successful photo post. Local evidence is in `.context/fb-photo-*.log` and `.context/fb-video-red.log`. Verify actual rendering and permission grants separately with the [opt-in Page cases](launch-provider-acceptance.md#social-status-notes-audited-2026-12-10).

### Facebook reporting and delivery links

[Meta's Page metric definitions](https://developers.facebook.com/docs/graph-api/reference/insights/) include Stories and ads in content views. The report shows Page totals and ranks recent published posts separately. It cannot assign Page views to individual Stories. Page history uses consecutive windows of up to 30 Pacific days. A failed window fails the refresh so a partial period cannot replace the last complete snapshot.

Local checks cover a 90-day range, overlapping samples, a daylight-saving transition, throttling, reaction totals, conflicting duplicate posts and delivery links. The worker keeps a confirmed receipt when the returned link is missing or unsupported. Compare the same dates against an authorized Page and verify direct links for each format before enabling live reporting.

### YouTube submission checks · 2026-12-14

PV06 now checks for one video before review, scheduling and delivery. A photo left over from another channel stays removable in the composer. Use the cover picker for a thumbnail. The composer and publisher count Unicode code points against the [YouTube title and description limits](https://developers.google.com/youtube/data/reference/rest/v3/videos#snippet.title).

Local evidence in `.context/youtube-input-*` covers draft correction, review submission, publishing rules and offline validation. A real upload still requires separate approval.

### YouTube channel checks and categories · local verification

The [CLI and MCP guide](../features/youtube-publishing.md) covers category discovery, private drafts, explicit clearing and scheduling. Both tools save against the latest draft version and retain channel settings, per-target timing and attachment metadata on edits. The compiled CLI fixture verifies replay and the hosted MCP check rejects missing scope and mismatched workspace before category lookup.

Open the YouTube channel options and enter a two-letter country code to browse [assignable categories](https://developers.google.com/youtube/data/reference/rest/v3/videoCategories). Keep **YouTube default** to omit the category. Changing the country or encountering a lookup error leaves the saved choice intact until the author selects another category or clears it.

API and SDK clients with `accounts:read` can request `GET /v1/workspaces/{workspaceId}/connections/{id}/youtube-categories?regionCode=US`. Save the chosen ID and country together in the target settings, for example `{"platform":"YOUTUBE","values":{"category":{"id":"27","regionCode":"US"},"privacy":"PRIVATE","madeForKids":false}}`. The publisher checks availability when starting a new upload. Resuming the same upload keeps its original metadata.

New checkpoints bind the upload to its post, connection and channel. The publisher verifies the refreshed channel before sending media and checks the channel on the video receipt. The worker regression simulates a lost final response, successful recovery from the same session, a failed thumbnail and a replay. Live checks still require an authorized channel, upload access and verification of the processed video.

### Threads publishing controls · local verification

Select a Threads account and open its options. The [composer](../../apps/app/features/publishing/editor/sidebar/threads-settings.tsx) and both SDKs use `replyControl` with `everyone`, `following`, `mentioned` or `followers`. The [publisher](../../packages/connections/src/platforms/threads/publish.ts) translates that setting to [Meta’s reply controls](https://developers.facebook.com/documentation/threads/reference/publishing) for every segment, including a resumed carousel. Individual carousel items carry media and alt text only.

Optional `topicTag` and `previewLink` apply to the first post. Use a topic of 1–50 characters without periods or ampersands. A custom preview requires a text-only first post and a public HTTP or HTTPS URL without credentials. When omitted, [Threads handles the first link](https://developers.facebook.com/documentation/threads/posts). A link to another Threads post can become a quote. Check actual audience restrictions, topics and previews with an authorized profile before release.

The scheduled revision test saves and reloads both settings snapshots. The [worker test](../../packages/worker/publish-target.integration.test.ts) runs the same job twice against simulated provider responses and checks the outgoing parameters. The connection tests also interrupt a mixed-media sequence and verify the resumed parent. The browser composer tests cover validation, account settings and clearing fields.

### Pinterest submission and verification · 2026-12-14

A scheduled review accepted a Pin without media. The post service now checks the target group for exactly one ready workspace image or video, the title and description limits, and the board before submission. Incomplete drafts remain editable. PV08 covers opt-in board and section verification, including the saved Pin URL and account identity.

Local tests passed 281 service, 160 worker and 121 API integrations against disposable PostgreSQL, four type checks, the Workers boundary and 23 offline verification cases. The production case remained disabled. See `.context/pin-validation-*`. Live collaborator permissions and final presentation still need separately authorized checks.

The composer now edits Pin titles on standard and video layouts. A shared Pinterest and YouTube video uses one title. The generic preview and the readiness checks use the selected account's version. Saving the draft keeps the scheduled revision intact. Missing boards, invalid media and overlong imported titles appear before submission.

Local checks in `.context/pin-validation-preview-*` passed 279 app tests, 16 desktop and mobile browser cases, app typechecking and the worker import check. Screenshots in `.context/pin-preview-*.png` show the edited title. These checks use fixtures.

### Pinterest board and section discovery

The [Pinterest publishing guide](../features/pinterest-publishing.md) covers the editor, CLI, HTTP, SDKs and MCP. Destination pages require an active Pinterest account and workspace account-read access. Board changes reset the section. Approval shows the selected revision’s destination. Delivery rejects mismatched and ad-only board lookups before upload. A conflicting creation receipt requires reconciliation. Verify live boards, sections and permissions separately.

### Bluesky language tags

Choose **Post languages** in the account options or use `delulu post --to bluesky --bluesky-languages en,hi --draft "Hello"`. API and SDK clients set `{"platform":"BLUESKY","values":{"languages":["en","hi"]}}` on the target settings. MCP accepts `blueskyLanguages` on create and update. Omit the setting to leave the language unspecified on new posts. The composer can clear a saved choice.

The [Bluesky post lexicon](https://github.com/bluesky-social/atproto/blob/main/packages/api/lexicons/app/bsky/feed/post.json) accepts up to three tags. Use distinct language tags with a two- or three-letter primary code. Each segment of a thread receives the same canonical tags. Submission rejects unsupported reply restrictions. Local checks cover validation, revision storage and reload, thread payloads, mixed targets and editor behavior. Verify actual rendering with an authorized account. External link cards remain open.

### Bluesky quotes and outbound replies · local verification

The [publishing guide](../features/bluesky-publishing.md) covers the composer, CLI, MCP, HTTP and SDKs. Authors preview a public post and save its URI, CID and thread root. The publisher compares those references before the first media upload or record creation. Restart tests retain the external root and the last confirmed parent. The approval view uses the selected revision. The public lookup requires an active workspace connection and sends no account credentials upstream. Live rendering and access remain unverified.

### Bluesky hashtags and link cards

The publisher marks tags with UTF-8 byte offsets and leaves URL fragments intact. The first segment accepts an authored link card alongside a quote or outbound reply. The approved revision carries its URL, title and optional description. Delulu never looks up the destination for metadata. Submission and delivery reject a first-segment attachment conflict. Confirm live rendering during PV09.

### Daily advertising reports and Google conversion actions · private verification

Choose **Group by day** in a saved Google or Meta report. The private report request accepts `breakdown: "day"`. Omitting it preserves the range total and existing CSV columns. Daily rows include `date` in the advertising account's time zone. The server requests [Google date segments](https://developers.google.com/google-ads/api/docs/reporting/segmentation) or [Meta one-day increments](https://developers.facebook.com/docs/marketing-api/reference/ad-account/insights/). A missing day does not imply zero spend. Changing the grouping starts a fresh report. The dashboard and full CSV export reject duplicate entity and date pairs across pages.

Use private `POST /v1/workspaces/:workspaceId/advertising/google/conversion-actions` with `customerId`, `grantId` and an optional cursor to inspect [action ownership, status, primary goal setting, attribution model and lookback windows](https://developers.google.com/google-ads/api/fields/v26/conversion_action). The API uses the saved login route. A system action can lack an owner. An action visible in a report may belong to a different account. Visibility does not establish upload permission.

Local evidence under `.context/ads-daily-*` covers direct and managed access, grant removal, cursor separation, exact spend, sparse dates, invalid ranges and metadata. Compare against authorized provider accounts before enabling either feature. In the Google report, select **Conversion actions** and choose **Load conversion actions**. Missing settings appear as unavailable.

### Advertising session recovery · 2026-12-14

Meta previously displayed a successful connection for an unsolicited completion receipt. The browser now requires the saved selection and completion ID before clearing the proof. A delayed status cannot resume a replaced attempt. Both advertising clients discard late discovery pages after the tab changes attempts. Google also checks the inspected root and rejects mismatched manager IDs, duplicate customers and the manager's own ID on client pages.

Use the Google and Meta advertising browser suites to exercise lost callbacks, denied access, refresh, selection recovery and an unexpected customer on either the first or next page. Local evidence is under `.context/ads-session-*`. These tests use simulated endpoints.

### Google conversion events · private verification

These routes are exercised through the private Google Ads handler and [migration 0050](../../packages/db/migrations/0050_meta_and_google_advertising.sql). They are excluded from the public API. The private connection preview requests Ads access by default. Select **Request conversion measurement access** before continuing to add the Data Manager scope. A cancelled connection resets that choice. No real events, submissions for app review or live account authorizations have been performed here.

Use the [Data Manager API](https://developers.google.com/google-ads/api/docs/conversions/upload-offline) for new Google Ads offline conversion integrations. The private client can request measurement access with `googleAdsConsent(client, context, storage).start(redirectUri, { measurement: true })`. The authorization attempt and encrypted grant preserve this choice. Both the Ads and Data Manager scopes must be present. An old grant lacks measurement permission. Refresh can omit unchanged scopes but cannot broaden or drop them.

All four operations use POST under `/v1/workspaces/:workspaceId/advertising/google/conversions/` with an owner or administrator session. The client application must obtain consent before collecting or sending a click identifier. The service checks the caller's declaration and cannot independently establish that consent was collected.

1. **Validate** with `validate` using the selected `customerId`, `grantId`, and `actionId`, a fresh lowercase UUIDv4 `eventId`, `occurredAt` in Unix milliseconds, `gclid`, a nonnegative numeric `value`, the account's `currency`, `adUserData` set to `granted` and `adPersonalization` set to `granted` or `denied`. Only web events for an enabled UPLOAD_CLICKS action owned by this customer are supported. The saved manager route is used when present. [Validation](https://developers.google.com/data-manager/api/reference/rest/v1/events/ingest) sends the event to Google with `validateOnly` enabled. It needs the same live data authorization as delivery.
2. **Submit** with `submit` using the same event, operator and grant within ten minutes. Add `action` set to `SUBMIT_CONVERSION`. The server claims the event before delivery. A changed value, identifier or consent conflicts with its fingerprint. A definitive rejection requires fresh validation before retry. A lost acknowledgement or a pending send older than sixty seconds stays uncertain and must be investigated without resending. Do not generate a replacement ID to bypass deduplication.
3. **Check delivery** with `status` using just the four IDs. An accepted request still needs [provider processing](https://developers.google.com/data-manager/api/reference/rest/v1/requestStatus/retrieve). The server checks the destination before recording the outcome. Processing success does not guarantee attribution. Errors are grouped into consent, click identifier, duplicate, age and other failures. Provider messages stay private.
4. **Read history** with `history` using customer, grant and action IDs. The default and maximum page size is 25. Pass `limit` for a smaller page and `cursor` for the next one. Entries are ordered by initial validation, newest first. The local record stores the event UUID, fingerprint, account and operator references, timing, attempt count, request ID and status. It excludes the raw event and click ID. Disconnect cuts off access and preserves duplicate protection. Workspace removal cascades to these records.

Local tests use simulated Google responses and disposable PostgreSQL. See [HTTP coverage](../../apps/api/test/google-advertising.test.ts), [client consent](../../packages/client/src/google-ads.test.ts) and [scope rotation](../../packages/services/src/google-ads-oauth.test.ts). Before release, reconcile the migration journals, approve the retention period, verify the project and consent screen, then compare an authorized test event with the destination and diagnostics in Google. Cross-account action ownership, customer identity matching beyond GCLID and adjustments remain open.

### Meta conversion events · private verification

The isolated API test harness exercises these POST operations under `/v1/workspaces/:workspaceId/advertising/meta/`. They are absent from the deployed router and public SDK. No live delivery or customer provisioning has been verified.

- Use `pixels` to page through available pixels on a management account. The private installation service binds one pixel, HTTPS origin, partner identifier and encrypted system user credential to the account grant. The operator must independently verify domain ownership and partner registration. Replacing an installation requires the previous revision. Check `pixels/status` and remove the exact revision with `pixels/revoke`. Replacing or retiring the grant clears the separate credential.
- Use `conversions/submit` only after collecting explicit consent for both data use and personalization. Supply a fresh Purchase or Lead, the account currency, a canonical page URL without query or fragment, a browser user agent and the same event UUID used for browser deduplication. Keep identifiers out of the URL path. The adapter normalizes and hashes the email and rechecks both credentials, account access and pixel membership before claiming delivery.
- `SEND_TEST_EVENT` requires a test code. `SUBMIT_CONVERSION` excludes it. Both send data to Meta when connected. Each requires separate live authorization. An accepted receipt means Meta acknowledged one event. Check attribution separately.
- Recover with `conversions/status` or page through `conversions/history` for the current pixel revision. An event ID is reserved per workspace and pixel across grant changes. Only a definitive rejection permits another identical attempt by the same operator. Ambiguous results stay unresolved. The delivery table stores a keyed fingerprint and receipt metadata without the original event payload.

Before release, complete [platform review](provider-access.md#meta-conversions-api-platform-review), verify access with two separate customer accounts, and compare a permitted test receipt with Events Manager. Review [server event fields](https://developers.facebook.com/documentation/ads-commerce/conversions-api/parameters/server-event) and [customer information](https://developers.facebook.com/documentation/ads-commerce/conversions-api/parameters/customer-information-parameters) before increasing coverage.

### Reviewing conversion delivery in the private dashboard

Google Ads and Meta share a receipt view in the private connection preview. Open **Review saved accounts** and select a connected account.

- For Google, open **View report**, select **Conversion actions** and choose **Load conversion actions**. The account's own click upload actions offer **View delivery history**. **Check delivery** can query Google for an accepted or processing event. Warnings and error categories appear alongside the outcome.
- For Meta, use **Review connected pixel** on a management grant. **View delivery history** shows only the installed pixel revision and distinguishes test events from live ones. **Check delivery** reads the stored receipt. Use Events Manager to verify downstream processing.
- **Older events** advances one page. **Refresh delivery history** returns to the newest receipts. An unconfirmed delivery may already have reached the provider. Check its event ID before taking further action. These controls never resubmit an event.
- **Disconnect pixel** requires confirmation and targets the displayed revision. If confirmation is lost, review the connection again. A replacement pixel needs its own confirmation. Removing the pixel leaves ad campaigns running.

The [browser cases](../../apps/app/testing/browser/tests/conversion-delivery.browser.ts) use synthetic accounts. Run `pnpm --filter app test:browser conversion-delivery.browser.ts` for both themes. The [Google](../../apps/api/test/google-advertising.test.ts) and [Meta](../../apps/api/test/meta-conversions.test.ts) HTTP tests exercise the private handlers separately with disposable PostgreSQL. Local evidence is in `.context/conversion-review-*` and `.context/fb-pages-delivery-api.log`. Public routing, approved provider access, actual delivery and attribution checks remain open.

### Advertising conversion reporting · 2026-12-14

In a saved advertising account, choose **View report**, select a level and dates, then **Run report**. Continue using the same customer, grant and date range for subsequent pages. Start a new report if an older cursor is rejected after rollout.

- The private Google Ads report returns [conversions](https://developers.google.com/google-ads/api/fields/v26/metrics#metrics.conversions) and [conversionsValue](https://developers.google.com/google-ads/api/fields/v26/metrics#metrics.conversions_value) for account, campaign, ad group and ad rows. These numbers include conversion actions selected for reporting. Preserve fractional credit and zero. Missing metrics are null. Spend keeps its existing exact micros representation.
- For Meta, expand **Actions by type**. The private report pairs [actions and action values](https://github.com/facebook/facebook-python-business-sdk/blob/main/facebook_business/adobjects/adsinsights.py) by [action type](https://github.com/facebook/facebook-python-business-sdk/blob/main/facebook_business/adobjects/adsactionstats.py). Each entry carries a type and decimal strings for count and value. An absent side is null. A missing breakdown is null and an explicitly empty list stays empty. Repeated types in one list invalidate the page. Compare overlapping action categories separately under the displayed attribution setting.

At `95014f54` the new tests exposed missing Google metrics and unchecked Meta action records. After the change, local verification passed 1,319 backend unit tests with one skip, 570 disposable database tests, 51 client tests, 258 app tests and 38 desktop and mobile advertising cases. Fixtures cover reordered action types, missing and empty lists, duplicate rejection, fractional credit, exact decimal values, zero, invalid data and account boundaries.

The private reports read provider metrics. Google event submission requires the separate consent flow above. Meta submissions require the separately authorized pixel described above. For live acceptance, compare the same dates, time zone, currency and attribution settings in each provider console. Recheck the period after late conversions arrive. Record the comparison privately before claiming accuracy.

### Private advertising CSV exports

**Spend so far** adds all accepted Google Ads or Meta rows across loaded batches for the selected report. **Total spend** appears when there is no next cursor. A missing spend amount anywhere makes the total unavailable. An empty final batch retains the previous subtotal. A report with no rows shows no total. The dashboard preserves decimal precision, including zeros, and counts each entity once even after retries. Compare the total with the spend column across all exported batches for that run. Provider changes during pagination may cause a fresh report to differ.

On 2026-12-14, 289 app tests and 38 desktop and mobile advertising checks passed locally. Fixtures cover a 10,000-row response, a repeated cursor, retry, fractional amounts, zero spend and missing values. See `.context/ads-sum-*`. Live console comparisons remain open.

During a report run, the dashboard discards a batch if a Google Ads or Meta entity repeats or the provider returns a previously seen cursor. Google ad identities include the group ID. **Retry next results** requests the same continuation without exporting the rejected batch. **Run report** starts a new history. Local tests on 2026-12-14 reproduced four failures across desktop and mobile before the fix. All 38 advertising browser checks and 284 app tests passed afterward. See `.context/pin-validation-ads-pages-*.log`.

Run a Google Ads or Meta metrics report and choose **Export**. The count includes every row in the current provider response, even across local groups of 25. This saves the displayed batch. For paginated results, **Download full report (CSV)** starts a fresh read from the first batch. It keeps the on-screen total and pagination unchanged. Every row records the account, currency, time zone, inclusive dates, retrieval timestamp and whether its source batch had a continuation. A final empty response can end the export without adding a row. A fresh read may differ from the batches on screen. Import IDs and decimal strings as text when checking precision in a spreadsheet.

The full download stops without saving a partial file if the selection changes, a read fails, or the provider repeats a row or cursor. Use **Cancel download** to stop early. Browser exports support up to 100 batches, 100,000 rows and 32 MiB per file. Narrow the date range or save the individual batches for larger reports.

Compare Google cost in micros and conversions against the same direct or manager route and account type. Compare Meta actions by type and attribution setting. Each Meta entity occupies one row with its actions in a JSON cell so summing spend counts each entity once. Blank metrics indicate unavailable data. Exports use the validated response already in the browser and omit grants and pagination tokens.

The fixture first reproduced a missing download action. Local verification passed 52 client tests, 270 app tests and 68 desktop and mobile browser cases across advertising and analytics. Checks included rejected accounts and dates, empty results, keyboard downloads, formula handling, large decimal strings and a 26-row batch. See `.context/ads-export-*` for local logs and screenshots. Provider comparisons remain outstanding.

### Google Ads account selection and reporting · local verification

The private adapter checks direct access and the selected manager hierarchy on each read. It loads aggregated account, campaign, ad group and ad metrics and lists creative assets separately. Spend retains integer micros and a six-place decimal string. Missing counters remain null.

30 Google Ads fixture tests passed within 224 service tests. Fresh disposable PostgreSQL 18 passed 233 service integration tests and three Meta advertising HTTP tests. Those database checks cover existing services including Meta. No ad changes or live calls were made.

The Google Ads consent helper now builds offline authorization with a fresh S256 challenge and state. It requires an independent app configuration, exchanges codes and caps access by the refresh grant lifetime. Fourteen simulated consent and refresh checks passed. See [Google Ads OAuth](https://developers.google.com/google-ads/api/docs/oauth/internals) and [time-based access](https://developers.google.com/identity/protocols/oauth2/web-server#time-based-access).

The private Google Ads services bind each consent to the signing user, workspace, browser proof and encrypted app revision. A committed code claim prevents duplicate exchanges. Interrupted exchanges become uncertain and require fresh consent. A verified direct or manager selection commits one encrypted customer grant and a recoverable receipt together. Disconnect the saved grant before selecting a different route for that customer. Reads recheck access before returning results. Refresh claims protect rotated tokens. Ambiguous refresh outcomes require reconnecting after cleanup.

The [Google Ads tables](../../packages/db/migrations/0050_meta_and_google_advertising.sql) were developed in isolated test schemas. Parallel setup and teardown initially blocked unrelated account writes through foreign keys to shared users and workspaces. Both advertising test fixtures now run the full migration history and proposal in a private schema. All HTTP services, including identity resolution, use the same isolated Postgres layer. No shared migration or live provider call was performed.

### Google Ads private HTTP and browser checks

- The [private contract](../../packages/contracts/src/google-advertising.ts) and [handlers](../../apps/api/src/google-advertising-handlers.ts) use authenticated workspace sessions and POST bodies. The [HTTP suite](../../apps/api/test/google-advertising.test.ts) verifies the complete manager flow, direct root inspection, permission failures, ambiguous exchange recovery, reporting, creative inventory and disconnect. Provider calls and Clerk responses are simulated.
- The [account picker](../../apps/app/features/advertising/google-connect.tsx) runs in the browser fixture at `/__google-ads`. Browser storage is scoped to the workspace, user and session. The browser strips callback parameters, checks the Google authorization URL, remembers the exact selection across retries and verifies the receipt. Reports start with the last seven complete days in the account time zone. Client lists and report results show at most 25 entries at a time.
- Both [credential cleanup jobs](../../apps/api/ENVIRONMENTS.md#advertising-credential-cleanup) have independent leases. Enable them only after the respective schema is promoted. Tests cover disabled cleanup, an expired attempt and immediate reentry.
- Remaining release work includes reconciling migration history, mounting the private routes and dashboard in the authenticated application, verifying ingress and analytics redaction, configuring approved credentials, testing revocation and comparing reporting totals on an authorized account. Public SDK, CLI and MCP access requires separate classification and scope checks.

Verification for `913bb233`, `521796bb` and `eee4178d` on 2026-12-13 used Node 24, disposable PostgreSQL 18 and local Chromium. The service and HTTP integration suites passed 245 and 92 tests. Unit checks passed 238 service, 184 API, 224 app and 33 client tests. The full browser suite passed 254 tests with eight existing skips. All 12 Google Ads and 14 Meta cases passed across desktop and mobile. Run `pnpm verify:browser` for the report under `apps/app/testing/browser/.cache/browser-report`. The Next production build using the self-host example settings succeeded with local workerd loopback connection warnings. The configured Wrangler dry run passed. These builds do not prove hosted OAuth or live reporting.

### Google Search campaign preview and paused creation · private verification

The private `POST /v1/workspaces/:workspaceId/advertising/google/campaigns/search/preview` operation verifies the stored customer, login route and grant, then prepares a [Search campaign](https://developers.google.com/google-ads/api/docs/campaigns/search-campaigns/getting-started) with manual CPC bidding, Google Search only and [presence targeting](https://developers.google.com/google-ads/api/docs/targeting/location-targeting). It requires location and language IDs, an explicit EU political advertising declaration and a future start in the account time zone.

Use the account currency and an integer string for the total amount in millionths. The preview uses an [unshared total budget](https://developers.google.com/google-ads/api/docs/campaigns/budgets/create-budgets) over [3 to 90 days](https://support.google.com/google-ads/faq/10286469?hl=en). The server fixes the requested status to paused and the [validation flag](https://developers.google.com/google-ads/api/reference/rpc/v26/MutateGoogleAdsRequest) to true. It rejects unexpected mutation results. The revision digest covers the grant binding, currency, time zone, account type and normalized operations. This digest grants no permission to spend.

The private `create-paused` operation requires the same operator, grant, customer and revision within 15 minutes of preview, plus an explicit `CREATE_PAUSED` action. It claims the saved draft before dispatch. The provider name includes a deterministic prefix for lookup. On a valid receipt the service saves the campaign and budget IDs and checks the paused configuration and exact targeting against Google before confirming. The `status` operation returns the last recorded result and confirmation time.

A lost reply or a claim older than 60 seconds becomes uncertain. Repeated creation requests return the recorded state. Use `reconcile` to look up the campaign without issuing another mutation. Missing, ambiguous, paginated or changed results stay uncertain. A crash before dispatch can therefore require operator review.

The private browser fixture accepts decimal currency amounts with up to six fractional digits. It validates the returned account, manager, campaign name and draft before offering a separate **Create paused campaign** button. Editing a field discards the preview. After a lost response, reopen the account and use **View submitted campaigns**. The private `history` operation lists 25 submissions per page for the current grant, ordered by request time and revision. **Check Google** performs read-only reconciliation. History excludes unsubmitted previews and stays on the server.

The schema remains a proposal and the routes stay outside the production API. Verification used simulated replies and disposable PostgreSQL. All 260 service, 184 API, 224 app and 33 client unit tests passed, along with 248 service and 97 HTTP integration tests. The local Next production build passed using example self-host settings with workerd loopback warnings. Google test-account verification remains open.

The preview browser run passed 256 cases with eight existing skips. An expanded recovery case caught a null first-page cursor. After omitting absent cursors, all 14 Google Ads cases passed on desktop and dark mobile fixtures. The test drops the create response, reloads, looks up the submission and verifies a single creation request across reconciliation.

### Google Search spend decisions · private verification

Use `campaigns/search/spend/review` to read the saved paused campaign and its latest decision. This is a local snapshot. The separate `spend/approve` request requires a signed-in owner or admin, an approval UUID, the exact grant, customer, campaign, budget and revision, the currency and total in millionths, and the explicit `APPROVE_SPEND` action. The service checks the current Google account and reads back the paused campaign and targeting before recording approval. The campaign must still have a future start in the account time zone.

The proposed approval window is 15 minutes. Reusing an ID returns its recorded decision without extending the window. A second approval needs a new ID and the prior decision must have expired or been revoked. The `spend/revoke` operation addresses one approval and records the revoking operator and time. Approval and revocation leave the campaign status unchanged. A consumed approval cannot be revoked. Use the separate pause action to stop an enabled campaign.

The private HTTP fixture checks mismatched budgets and currency, changed provider data, access denial, concurrent submissions, expiration and replay after revocation. The tests use disposable PostgreSQL and simulated Google responses. The schema remains outside the migration registry and these endpoints remain outside the production router.

### Google Search spend history · private verification

Under a submitted campaign, choose **Approval history** or **Activation and pause history**. Each shows records for the selected customer, grant, revision, campaign and budget. The private `campaigns/search/spend/audit` request takes the campaign key, a `kind` of `approvals` or `changes`, an optional limit of 1–25 and the previous page’s `nextCursor` as `after`. Pages start with the newest request. Use the first page again to refresh.

Approval records include the exact amount, currency, operator, deadline and any revocation or consumption. Change records link each activation to its approval and show who requested and confirmed it. A missing confirmation leaves the provider outcome unknown. These reads use local records and require the current grant and workspace access. They issue no Google requests. Use **Check status at Google** for an uncertain change.

### Google Search activation and pause · private verification

In the Google Ads fixture, open submitted campaigns and choose **Review spend** for a paused campaign. **Approve total spend** and **Activate campaign** are separate actions. Only the operator who approved the exact terms can activate. The private API rechecks account access, targeting, schedule and budget, then consumes the approval and records the change in one database transaction before sending a [status-only update](https://developers.google.com/google-ads/api/rest/common/mutate). The [provider status](https://developers.google.com/google-ads/api/reference/rpc/v26/CampaignStatusEnum.CampaignStatus) is read back before confirmation. Activation alone cannot establish policy eligibility or delivery.

If a response is lost, refresh submitted campaigns. After 60 seconds a change still in progress is reported as uncertain. **Check status at Google** reads the provider state without repeating the mutation. A repeated activation with the same approval ID returns current state, including after a later pause. Each explicit **Pause campaign** action gets its own request ID. Pause remains available for uncertain changes and verifies the exact customer, campaign and paused status even if budget or targeting changed.

The private schema records each request, operator, target state and confirmation. The spend window limits when activation may start. It does not automatically stop delivery. An external edit between the provider read and write is still possible. Validate these operations on an authorized Google test account before enabling any production route. No live changes or spend were requested during verification.

Verification passed 701 unit tests across the app, API, services and client, and 345 API and service integration tests. The full Chromium suite passed 258 cases with eight existing skips. Desktop and dark mobile both covered manager mismatch, review, approval, revocation, activation recovery and pause. The Next production build passed with example self-host settings and local workerd loopback warnings. Type checks, SDK generation checks and connection boundaries passed.

### Google Search ad group and responsive ad · private verification

Select **Include a responsive Search ad** in the account fixture. The private API accepts one [standard Search ad group](https://developers.google.com/google-ads/api/docs/campaigns/search-campaigns/getting-started) with a manual CPC bid, one to 100 [keywords](https://developers.google.com/google-ads/api/reference/rpc/v26/KeywordInfo), an HTTPS landing page, three to fifteen headlines and two to four descriptions. Exact, phrase and broad matches are explicit. The form accepts up to six decimal places for the bid and prevents a bid larger than the total budget.

The server orders keywords before hashing the draft. The saved revision binds the bid, every keyword and match type, destination and text assets. The parent campaign is created paused. Its group, keywords and ad are enabled in the same request so they can serve after a separate approved activation. A draft without the group can be created paused but cannot receive spend approval.

Recovery, approval and activation verify the [group](https://developers.google.com/google-ads/api/fields/v26/ad_group), [criteria](https://developers.google.com/google-ads/api/fields/v26/ad_group_criterion) and [ad](https://developers.google.com/google-ads/api/fields/v26/ad_group_ad) under the saved campaign. Checks reject extra or missing children, unexpected pagination, bid changes, changed copy, URL overrides and changed targeting. Operators can still request a pause after drift. The verification fixtures use mock provider responses. Test-account acceptance must confirm live query compatibility, returned field defaults, provider normalization of copy and URLs, and policy review before enabling production writes.

Local checks passed 720 unit tests, 345 integration tests and 258 browser cases with eight existing skips. All 16 Google Ads browser cases passed. The Next production build passed using self-host example values with local workerd loopback warnings. Contract, client, service, app and API type checks passed alongside Biome, SDK generation and the connection boundary check.

### Video covers and interrupted CLI submissions · local verification

The CLI and MCP can set, replace and clear a video cover. The compiled CLI fixture exercised a TikTok frame paired with a YouTube thumbnail, validated same-workspace media and checked that selecting frame zero removed the previous image. Caption-only edits retain the selection.

An interrupted response after a post write exposed two sources of retry conflicts. The CLI now derives the default group ID from the workspace and submission key and records completed local upload IDs in the existing operation journal. The fixture truncated the first response after receiving the request and verified an identical second request with no further uploads. A separate concurrency check verifies that competing uploads for the same attachment converge on one ID. Concurrent attempts can still transfer bytes twice before the first ID is recorded. Recovery of local uploads depends on retaining the journal entry.

The disposable PostgreSQL post revision suite passed 21 tests, including concurrent identical submissions with one enqueue. Hosting, provider acceptance and migration history remain separate release checks.

### Report details and approval gates · local verification on 2026-12-13

- At `d6e84672` the browser suite passed 284 checks with eight skips. Desktop and mobile fixtures covered missing comparison periods, reported zeroes and cached results. Report details read the existing response without requesting a refresh.
- At `3a559d31` explicit review requests from owners hold both scheduled and immediate posts until approval. The disposable PostgreSQL service suite passed 258 tests. This change leaves existing jobs untouched.
- At `0269b9f6` an externally installed JavaScript SDK scheduled a post against the local API with separate author and reviewer keys. The test exercised replay, denied author approval, a stale reviewer revision and approval of the selected revision with its schedule intact. The Python installation run passed 104 API tests against disposable PostgreSQL. Neither run dispatched a live post.

### Recovery and delivery reporting · 2026-12-13

- At `fdf4c9f2`, dated drafts and implicit schedules produce distinct request fingerprints under the same submission ID. Ambiguous historical requests return a conflict. Check the original post before choosing another key. The disposable PostgreSQL service suite passed 260 tests.
- At `1a0610d7`, the externally installed JavaScript SDK approved a synthetic Threads schedule and read the published target after the captured job ran twice. The packaged [delivery report example](../../packages/sdk/examples/delivery-report.mjs) matched the target to synthetic metrics and preserved the distinction between zero and unavailable data. The test invoked the worker directly with a simulated publisher. It did not wait for an alarm.
- At `119d7f89`, the worker can finalize complete Threads and X segment receipts after lease expiry and recover the published post ID for an X Article on exhaustion. It requires distinct numeric IDs for every segment or both Article and post IDs. A missing permalink stays empty. Partial receipts still require reconciliation. This change does not revisit historical failures automatically.
- Four concurrent recoveries of the same confirmed thread produced one completion event and no provider calls. Local results include 402 provider tests, five worker unit tests with one skip, 52 worker and 104 HTTP integration tests against disposable PostgreSQL, and the installed SDK scenario. Provider access and live delivery remain unverified.

### Central-host branded authentication · 2026-12-13

At `692c90af`, published welcome pages lead to `/b/{slug}/sign-in` and `/b/{slug}/sign-up` on the configured app host. Each route checks the requested slug against the public presentation and keeps Clerk steps within that brand. Successful authentication returns to the ordinary workspace and onboarding flow. A slug grants no membership. Both standard and branded registration require an explicit enabled response from the configured instance API. If that check fails, sign-in remains available.

Local verification passed 241 app tests, 284 browser cases with eight skips, app type checking, the connection boundary and a production Next build. With Next bound to `localhost` and a loopback API fixture, HTTP checks covered two brands, a nested factor step, no-store responses, disabled and unavailable registration, unknown routes and revocation. The browser fixtures replace Clerk. The example Clerk development handshake was observed without following it. Real sessions, custom domains, DNS, TLS and provider callbacks still require separate verification.

### Branded review recovery and optional scripts · 2026-12-14

An open sign-in or registration page now checks its 15-minute review return at expiry and on tab restoration. If the return is unavailable the page retains the current published brand and its support links. Only consumption returns the destination. The dashboard and advertising approval screens share the same timer cleanup behavior.

Direct visits to `/share/` and `/b/` skip the optional analytics, feedback, affiliate and browser replay initializers. Keep review entry as a full document navigation. Unmounting a React component cannot unload a tracker already initialized by a previous page. Check infrastructure logs and live identity-provider behavior separately.

Two browser cases and four layout assertions reproduced the gaps. Local verification passed 277 app tests, type checking, lint, the Workers boundary and a production build with local workerd connection warnings. The sharing, branding and advertising fixtures passed 73 browser cases with one existing skip. Chromium hydrated anonymous HTML from the compiled loopback server with external requests intercepted. The ordinary sign-in control requested optional scripts. The share page and two agency pages did not. A synthetic Clerk handshake could not complete on localhost. See `.context/brand-review-*`.

### Central-host review links · 2026-12-13

At `cdaa1e03`, public and member previews use the published brand of the workspace that owns the link. A query parameter cannot select another agency. Successful responses disallow caching. The browser scopes saved guest names to the brand and post, ignores the previous global name and clears drafts when the link or session changes. The SDK contract accepts older servers that omit the brand.

At `11100fe4`, the API request logger redacts the token on all four matched preview and feedback routes. A regression reproduced the original log exposure with a synthetic token and verified redaction even on denied requests. This change does not remove historical entries. Check hosting and proxy logs separately before rollout.

Local checks passed 751 unit tests across the app, services, API and JavaScript SDK, 260 service and 106 HTTP integration tests on disposable PostgreSQL, both installed SDK checks, and 286 browser cases with eight skips. The app production build passed with local workerd connection warnings. No custom host, production log or live provider was accessed.

### Bluesky and TikTok receipt recovery · 2026-12-13

- At `b4936446`, a complete Bluesky thread survives lease expiry or attempts exhaustion. Every segment must have a distinct record URI belonging to the connected writer and a nonempty CID. A create still in flight prevents automatic completion. Four concurrent recoveries produced one completion event without reopening a session. Repeated record URIs stop further sends.
- At `263d4f8e`, status decoding preserves the decimal source of numeric TikTok post IDs. The transport test reproduced rounding a 19-digit ID before the fix and verified the exact ID in the checkpoint, permalink and replay afterward. A runtime that cannot recover an unsafe integer rejects it. Historical rounded IDs still need reconciliation.
- At `c77ed893`, the worker can finalize a completed TikTok publication from a saved public ID or a private SELF_ONLY completion. Public posts awaiting a record ID still require polling. A handoff to a creator does not establish publication.

Local verification passed 413 provider tests, five worker unit tests with one skip, 61 worker integration tests against disposable PostgreSQL, type checks for both packages, lint and the Workers boundary check. The tests use simulated provider responses. Live access and delivery remain unverified.

### YouTube confirmation and Python delivery reports · 2026-12-13

At `7f076453`, the worker checks the saved YouTube video ID against the selected post, connection and channel. Expired leases resume outstanding thumbnail work. A missing cover, disconnected account or exhausted retry cannot erase a confirmed video. An upload session or thumbnail flag alone cannot establish publication. Older receipts without identity bindings still require reconciliation at exhaustion. The provider fixture interrupted the first run after saving the video, observed one thumbnail request on restart and no HTTP requests on a subsequent replay. Local verification passed 416 provider tests, 72 worker database tests, five worker unit tests with one skip, both package type checks and the Workers boundary.

At `fc6c55bf`, the [Python delivery helper](../../packages/python-sdk/README.md#follow-a-scheduled-delivery) matches the selected revision, target and provider ID to seven-day insights. Both externally installed SDKs exercised separate author, approver and reader credentials, submission replay, stale approval rejection, one captured delivery run twice, and synthetic metrics including zero and unavailable values. The Python verification command checks that the approval scenario actually ran. Local results include 12 installed Python tests, 107 HTTP integration tests on disposable PostgreSQL, 184 API unit tests and the installed JavaScript and TypeScript checks. Neither package was released. No live provider or production environment participated.

### Installed SDK webhook verification · 2026-12-14

The Python wheel includes a [single-host completion receiver](../../packages/python-sdk/delulu_sdk/examples/receive_completion.py). It verifies the request before opening SQLite. The workspace and event ID form a unique key across repeated deliveries. The [installed tests](../../packages/python-sdk/tests/test_receipts.py) cover competing writers, a reopened database, a changed event under an existing key, denied analytics events and failed writes. Run `python3 packages/python-sdk/verify.py` locally. The example records a receipt only. External effects need their own idempotency and retry handling.

The [receiver guide](../../apps/docs/content/docs/getting-started/webhooks.mdx) shows how to verify raw completion requests in server-side JavaScript, TypeScript and Python. Both SDKs validate the signature, delivery time, workspace and versioned payload before returning the event. The caller opts into analytics separately and must store a unique workspace and event ID before acknowledging a delivery.

Shared fixtures signed by the installed Svix library reproduced acceptance of a duplicated header in JavaScript and a malformed event ID in both clients before the fixes. External npm and wheel installations verified 85 operations each, including separate reviewed scheduling journeys with disposable PostgreSQL. Local runs passed 47 JavaScript SDK tests, 22 Python tests, the signed loopback receiver test, 121 HTTP integration cases and a TypeScript consumer check. All 45 documentation pages built and passed link checks. No registry publication, live endpoint or production key rotation was attempted.

### Workspace webhook delivery history and replay · 2026-12-13

At `0a55cf5b`, enrolled workspaces can inspect accepted post and analytics completion events and delivery attempts through the [public API and SDKs](../../apps/docs/content/docs/getting-started/webhooks.mdx#inspect-and-replay-a-failed-delivery). Replay requires a separate write grant, a failed attempt and a matching active destination. The original message, workspace, event and source are checked before resend. No migration is required.

The provider's example `atmpt_` ID reproduced two failures before the contract fix. The final run passed 109 HTTP integration cases against disposable PostgreSQL with simulated delivery requests. The installed Python and JS clients passed their reviewed-post checks. The JS package exposed 84 operations. Other checks passed 260 service integrations, 242 app tests and 286 browser tests with eight skips. The app built and all 58 docs pages passed link checks. Local merge rehearsals succeeded for 284, 285, 314, 315 and 320.

Enrollment remains operator-managed. Verify live delivery and replay with an authorized test endpoint. An accepted replay still requires confirmation at the receiver. Endpoint changes can race the provider request and automatic retries may overlap it. See [failure handling](../workspace-webhooks.md#failure-handling) for recovery boundaries.

### CLI and MCP webhook recovery · 2026-12-13

Through `89d6ff48`, the [CLI](../../apps/docs/content/docs/cli/commands.mdx) and [MCP](../../apps/docs/content/docs/mcp/tools.mdx) share contract validation for paged events, attempts and confirmed replay. Default CLI login requests no webhook scopes. An isolated local issuer captured both optional scope sets and denied the challenge before opening a browser. Hosted MCP checks rejected a changed workspace, revoked token, missing confirmation and insufficient scopes. The built stdio executable advertised all three operations and retrieved a cursor from a loopback API with one authenticated request.

Local checks passed 45 shared client, 98 CLI, 19 MCP, 243 app and 108 API integration tests, four type checks, the Workers boundary check and the app, MCP and 58-page docs builds. The channel branches share the same command input helper. Merge rehearsals against all five dependent branches passed. Hosted OAuth, live endpoint delivery and production deployment remain unverified.

### Pinterest and Instagram recovery · 2026-12-13

A worker interruption after saving provider progress but before committing its execution outcome reproduced two incorrect failures at exhaustion. Pinterest now saves a confirmed Pin ID with the post, connection, board and section for both image and video creates. A matching receipt restores the permalink. Instagram still attempts its permalink lookup during normal recovery. At exhaustion a confirmed media ID bound to the post, connection and profile can finish the target without a permalink. An unknown create still requires reconciliation.

Verification passed 419 provider tests, five worker unit tests with one skip and 74 disposable PostgreSQL worker cases. The interrupted jobs each emitted one completion and did not repeat the provider create. Both package type checks and the Workers boundary check passed. Provider calls used fixtures.

### LinkedIn, Google Business Profile and Farcaster recovery · 2026-12-13

The worker can now finish a confirmed publication after a crash between the provider receipt and the worker outcome. The selected revision's target supplies the original post, connection and profile. LinkedIn also checks member or Page identity and audience. Google requires a live local post under the selected account and location with a matching topic type. Farcaster requires the signer’s FID and selected channel. A pending Google status cannot contain final receipt fields.

[LinkedIn's Posts API](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api) documents the 201 response and the post identifier in `x-restli-id`. The publisher checks for a share or UGC post URN compatible with reporting. Conflicting body identifiers or authors, missing headers and uncertain responses require reconciliation. A response lost before either durable write still needs account inspection.

All three interruption fixtures reproduced failed deliveries before the change. Repeat runs against disposable PostgreSQL recovered the same IDs and permalinks with one provider create and one completion each. Local verification passed 426 connection tests, five worker unit tests with one skip, 77 worker integrations, 108 API integrations, both type checks and the Workers boundary check. Providers were simulated. No production credentials, schema changes or approval submissions were involved.

### Facebook Page receipt recovery · 2026-12-13

The worker saves confirmed feed and Story IDs before optional permalink discovery. A confirmed Reel requires the requested video ID in the status response. A Page-qualified Story ID from another Page cannot confirm delivery, including during a read-only status check. Final receipts must match the selected post, connection, Page and public destination. Mixed final and polling state fails closed. A recovered feed or Story can have an empty link if the worker stopped before saving its enriched result.

The three interruption cases reproduced false failures after provider acceptance. The corrected runs restored each ID with one completion and no repeated create. Local checks passed 434 provider tests, five worker unit tests with one skip, 80 worker integrations, 108 API integrations, both type checks and the Workers boundary check. Live Page, Story and Reel checks still require an authorized test account.

### Meta lifetime budget decisions · private API verification

The [budget service](../../packages/services/src/meta-advertising-budget.ts) records an owner or admin's review of a paused campaign. Under `campaigns/budget`, `review` reads the saved draft and latest decision. A new `approve` request checks the management grant, account permissions and paused campaign at Meta again. It binds the campaign ID, account, grant, revision, currency and exact lifetime amount in minor units. The decision lasts 15 minutes. Replaying an approval ID preserves its original deadline and any revocation. Use `revoke` with that ID to withdraw it.

The private endpoints and proposed table remain outside the deployed API and migration journal. Budget approval grants no permission to activate delivery. Ad set and creative review, production dashboard wiring and live provider verification remain open.

With simulated Meta and disposable PostgreSQL, simultaneous requests produced one approval and one conflict. The suite also covered a changed lifetime budget, active delivery, lost access, revocation, stale retries and expiry. All 109 API and 260 service integration tests passed. The service, client and API unit suites passed 517 tests in separate runs. Local evidence is in `.context/meta-budget-*.log`.

### Meta budget dashboard and audit · private verification

In the management fixture, open **Campaign history** and select **Review budget** on a confirmed paused campaign. Verify the objective, categories, countries, time zone and exact lifetime amount before choosing **Approve lifetime budget**. If the response is lost, review again to retrieve the latest decision. **Revoke approval** withdraws that decision. The dashboard hides actions when the account, grant, revision, campaign or budget differs from the expected values.

**Approval history** reads the private `campaigns/budget/audit` endpoint. It lists up to 25 records at a time in reverse insertion order, including the operator, approval ID, amount and deadline or revocation. The server resolves each cursor within the same workspace, account, grant and revision. The history request makes no calls to Meta. A disconnected account cannot retrieve these records.

Run the Meta API integration suite against disposable PostgreSQL and `pnpm verify:browser meta-advertising.browser.ts google-advertising.browser.ts` for both advertising fixtures. Live campaign delivery stays disabled.

Verification covered 760 unit tests, 109 API and 260 service integration tests, typechecks for all five affected packages and an app production build with local configuration. The build completed with workerd loopback connection errors. The full browser run for the budget controls passed 288 cases with eight existing skips. After adding the audit display, all 38 Meta and Google Ads browser checks passed on desktop and dark mobile. The Meta test rejects a mismatched currency, recovers a lost response with one approval request and pages from revoked to expired records. Local logs and screenshots are under `.context/meta-controls-*` and `.context/meta-audit-*`.

### TikTok publication identity · private verification

New [TikTok checkpoints](../../packages/connections/src/platforms/tiktok/checkpoint.ts) record the post, connection, creator and privacy setting from initiation through completion. A mismatch prevents polling, restarting or finalizing the operation. An additional saved worker outcome must agree with the bound receipt. The worker checks that the stored progress is unchanged before marking a conflict as failed. Inspect the provider account before retrying an ambiguous delivery.

Older checkpoints lack these four fields and still rely on the original target row. Keep the legacy decoder until those in-flight operations have settled. Do not infer missing historical identities. During rollout, a successful poll writes the new binding. Invalid operation IDs, multiple candidate post IDs and contradictory error or status evidence require reconciliation.

Simulated public and private posts recovered after interruption with a single create and completion each. Before the change, four mismatched targets and two conflicting worker outcomes could resume or report publication. The final run passed 454 provider and five worker unit tests with one existing skip, plus 91 worker and 109 API integration tests on disposable PostgreSQL. Local evidence is in `.context/tt-binding-*.log`. Live creator access and publication remain unverified.

### Interrupted X and Threads replies · 2026-12-13

A worker can resume a thread after a confirmed segment when the saved platform, post, connection, profile and segment count agree. The [thread checkpoint](../../packages/connections/src/thread-checkpoint.ts) marks a public write before dispatch. An uncertain result, repeated ID, invalid receipt or failed receipt write requires reconciliation. Older partial receipts lack the dispatch marker and remain ineligible for automatic lease recovery. Keep legacy decoding until those attempts settle.

Before the fix, the worker stopped after a confirmed root. The simulated Threads retry sent only the missing reply and recorded the original root. A concurrent PostgreSQL update also proved that a worker reading stale progress skips dispatch even when the attempt count stays unchanged. Local checks passed 466 provider tests, five worker unit tests with one existing skip, 95 publish-target integration tests and 109 API integration tests. Evidence is in `.context/thread-guard-*.log`. No live accounts were used.

### X attachment checks and approval details · 2026-12-14

PV03 previously accepted an X thread for review with a GIF and photo together in its second post. The submission service now checks the media type, MIME type and workspace for each attachment. The composer names the affected post and checks native Articles separately from short posts. Drafts remain editable.

Approvers can inspect selected Instagram Story and Trial Reel settings, Facebook Page destinations, Threads reply controls and preview links, explicit attachment descriptions, and YouTube tags, title and disclosures. The YouTube editor saves one tag per line. Desktop and mobile fixtures use different draft and submitted content.

Local evidence in `.context/x-submission-*` includes the original acceptance of the invalid thread, 303 service, 136 API and 174 worker integration cases on disposable PostgreSQL. Combined branch checks covered 56 approval and revision cases. Provider eligibility and live delivery remain unverified.

### Native X Article delivery · 2026-12-13

Fixed a worker preflight that rejected long Articles under the tweet limit. Fresh and resumed long Articles reached the simulated publisher, while an equally long tweet and an Article missing its title failed validation. The [Article checkpoint](../../packages/connections/src/platforms/twitter/article-checkpoint.ts) distinguishes a saved draft from an attempted publication and verifies ownership during recovery. Contradictory responses, an in-flight marker or a conflicting saved result require reconciliation.

Seven provider and recovery tests and four worker cases failed before the fixes. Local checks passed 474 provider tests, five worker unit tests with one existing skip, 101 publish-target integration tests and 109 API integration tests. Evidence is in `.context/article-*.log`. Provider eligibility and live [Article publication](https://docs.x.com/x-api/articles/publish-article) remain unverified.

### CMS job redelivery and Wix draft receipts · 2026-12-13

A duplicate [article job](../../packages/services/src/articles.ts) now waits for the existing two-minute claim to expire. It leaves the deadline unchanged. An expired claim with no confirmation becomes unknown and requires reconciliation. Wix records a late draft ID for review and stops before the live request. A completed review keeps its chosen ID. A fresh Wix create also requires an explicit unpublished draft status before the live write.

The original worker invalidated a fresh claim and the simulated Wix publisher sent a live request after expiry. Three additional fixtures reproduced a live request after a missing, unexpected or already published draft status. The fixes passed 291 service unit tests, 261 service integration tests and 109 HTTP API integration tests. The PostgreSQL fixtures cover late receipts before and after expiry processing, a concurrent completed review and repeat deliveries. Evidence is in `.context/cms-lease-*.log`. No deployed database or live provider was contacted.

### Wix category and tag selection · 2026-12-14

PV16 now includes paginated [category and tag discovery](../features/cms-destinations.md) through the editor, CLI, MCP and SDKs. [Wix draft creation](https://dev.wix.com/docs/api-reference/business-solutions/blog/draft-posts/create-draft-post) can ignore missing categories. The adapter checks site membership before writing and compares the selected IDs with provider receipts during confirmation and recovery. Local fixtures cover changed grants, missing terms and paging. Installation permissions and real draft and live receipts still need verification on an authorized site.

### Wix publication confirmation · 2026-12-14

[Wix draft updates](https://dev.wix.com/docs/api-reference/business-solutions/blog/draft-posts/update-draft-post) can change a draft while an older version remains public. For a public delivery, the [Wix adapter](../../packages/services/src/wix-blog.ts) checks the selected content, draft ID, published status and an explicit false value for [hasUnpublishedChanges](https://dev.wix.com/docs/api-reference/business-solutions/blog/draft-posts/get-draft-post). After a publish receipt it checks access and reads the draft once. If confirmation fails, the worker retains both returned IDs for review and withholds the URL. A lost reply leaves the live ID unknown. A draft-only update on an existing published post can be reconciled when the selected edits are explicitly pending.

The [adapter tests](../../packages/services/src/wix-blog.test.ts) cover missing evidence, mismatched content and identity, and access revoked after publication. [PostgreSQL tests](../../packages/services/test/integration/articles.test.ts) reproduce a false success after a lost reply and check that redelivery never resends an uncertain publication. Before enabling live delivery, verify that the Wix installation returns the explicit flag for synchronized posts and that changing only the editable draft sets it to true.

### CMS setup through the CLI and hosted MCP · 2026-12-13

The [destination guide](../features/cms-destinations.md) covers Shopify blog and author selection, Wix members and Webflow field discovery and mapping. Both tools use the existing accounts:write API and shared input decoder. A setup change now takes the same account lock as article scheduling and retry after validating the provider response. Repeating the current settings is safe. Changing a destination while it has queued, running or uncertain publications returns a conflict.

Before the fix the CLI and MCP lacked these commands and the service accepted changes to a queued Shopify author and Webflow field map. Local checks passed 45 client, 99 CLI, 19 MCP, 244 app, 291 service unit, 261 service integration and 109 API integration tests. The hosted route test uses simulated introspection and downstream responses and rejects insufficient grants, a different workspace and revoked access. The service tests use disposable PostgreSQL and simulated providers. Builds, type checks and lint passed. Evidence is in `.context/destination-*.log`. Live consent and provider writes remain unverified.

### Bluesky workspace analytics · 2026-12-13

[Bluesky reports](../features/bluesky-publishing.md#workspace-analytics) use public post lookups for up to 25 unambiguous workspace deliveries per completed UTC period. The current and comparison periods group lifetime interactions by delivery day. The sample covers the first post in each thread. Incomplete samples, unavailable fields and empty periods cannot produce a misleading zero total. The dashboard, CLI, MCP and existing analytics API use the same report.

Before implementation, the API rejected Bluesky and the dashboard omitted the interactions series. Local checks passed 191 API, 291 service, 474 connection, 244 app, 19 MCP and 99 CLI tests, 261 service and 110 API integration tests on disposable PostgreSQL, and 24 desktop and mobile analytics browser checks. Evidence is in `.context/sky-report-*.log` and `.context/sky-chart-*`. Confirm counts and visibility with a permitted account before claiming live accuracy.

### Farcaster workspace analytics · 2026-12-13

[Farcaster reports](../features/farcaster-analytics.md) count lifetime interactions by delivery day for up to 25 workspace casts in each completed UTC period. The dashboard, CLI, MCP and analytics API share the report. Refresh verifies signer approval and cast ownership. Missing counters and incomplete days remain unavailable.

The API originally rejected Farcaster. The new PostgreSQL test covers both periods, delivery deletion and revoked access. Local checks passed 198 API, 291 service, 474 connection, 244 app, 19 MCP and 99 CLI tests, 261 service and 111 API integration tests on disposable PostgreSQL, and 26 desktop and mobile analytics browser checks. Evidence is in `.context/cast-report-*.log`. Live account access, counts and costs still need verification.

### CLI review decisions · 2026-12-14

The [review guide](../features/publication-approval.md#review-from-the-cli) documents the new required revision argument for CLI approval and rejection, scoped login and explicit missed-slot options. The CLI and dashboard pair selected content with destinations by group ID and reject mismatched target revisions. Keep older CLI consumers on their existing version until their scripts pass the reviewed ID.

On loopback HTTP with disposable PostgreSQL, a read-only key previewed the selected Threads delivery and could not approve it. A stale revision conflicted. The matching decision and its replay produced one job carrying the selected revision and scheduled time. The device grant tests inspect the requested scopes before authorization. They do not establish live consent.

### MCP review submissions · 2026-12-13

The [MCP publishing tools](../../apps/docs/content/docs/mcp/tools.mdx) now include `submit_post_for_review` and `get_post_review`. Submission requires a delivery intent, targets and an idempotency key. Review status requires a separate read grant. Approval remains a separate decision.

Before implementation, both tools were missing. The local hosted handler sent identical review payloads after a lost response and rejected unauthorized calls. In-memory transport tests covered incomplete schedules and delivery upon approval. All 20 MCP and 245 app tests passed, along with both type checks, the compiled MCP build, the connection boundary and links across 58 generated docs pages. Evidence is in `.context/mcp-review-*.log`. Deployed OAuth and real publication remain unverified.

### Meta ad set settings · private verification

Choose **Ad set settings** in the Meta report selector and **Load ad sets**. The private client sends `accountId`, `grantId` and an optional cursor. Each page contains up to 25 [ad sets](https://github.com/facebook/facebook-python-business-sdk/blob/main/facebook_business/adobjects/adset.py) and shows the parent campaign, configured and effective status, optimization goal, billing event and daily and lifetime budgets in account currency minor units. A configured active ad set can still have a paused parent campaign. Missing budgets stay unavailable and zero stays zero.

Included countries and publisher platforms are a partial targeting summary. Custom audience details stay out of the response. Before live release, compare those fields and both statuses against Ads Manager for an authorized account with multiple pages, including ad sets using campaign budgets. Verify that losing the reporting grant prevents another page from loading. This endpoint cannot validate a complete targeting plan or authorize delivery.

The initial HTTP check returned 404. With simulated Meta responses, 262 service and 111 API integration tests passed on disposable PostgreSQL, including foreign and duplicate rows, cross-report cursors, missing fields, disconnected grants and empty pages. All 779 affected unit tests, 38 desktop and mobile advertising checks, package type checks, lint and the Workers boundary passed. The self-host example build passed with local workerd connection warnings. App type checking initially overlapped route regeneration and passed after the build. Evidence is in `.context/adsets-*.log`.

### Meta ad settings · private verification

Select **Ad settings** and **Load ads** in the private Meta reporting fixture. The client sends `accountId`, `grantId` and an optional cursor. Each page shows up to 25 [ads](https://github.com/facebook/facebook-python-business-sdk/blob/main/facebook_business/adobjects/ad.py) with campaign and ad set IDs, configured and effective statuses and the current creative assignment. When present, the [creative](https://github.com/facebook/facebook-python-business-sdk/blob/main/facebook_business/adobjects/adcreative.py) summary includes ID, name, status and object type. The result omits ad copy and provider links.

Several ads may use the same creative. Match spend by ad ID in the dated **Ad** report. A current assignment cannot establish which creative ran on a past date. A missing creative stays unavailable. A creative belonging to another account invalidates the page.

Before rollout, compare the IDs and statuses in Ads Manager for an authorized account. Check shared creatives, a paused parent, an unavailable creative and a second page. Verify that changing grants invalidates the cursor. No live access or delivery is enabled by this work.

The initial route test returned 404. Local checks passed 779 unit tests, 263 service and 111 API integration tests on disposable PostgreSQL, and 38 desktop and mobile advertising checks. They cover foreign ads and creatives, duplicate ads, shared and missing creatives, cursor isolation and recovery from a mismatched dashboard response. Type checks, lint, the connection boundary and the Next build passed with local workerd connection warnings. Evidence is in `.context/ad-inventory-*.log`.

### Migration status and branch comparison · 2026-12-13

The previous status command described an absent journal as an unmigrated database. The revised command reports unknown history and leaves the journal absent. Status and the migration runner share checks for duplicates, mismatched names and missing known steps. An older runner can still read a newer matching history without applying changes.

On disposable PostgreSQL, the 0044 checkout reported 44 recorded and zero pending on the base database. The same checkout reported unknown IDs 0045 through 0048 on the channel replay and exited unsuccessfully. All 15 database unit tests and 16 integration tests passed, including the real CLI against a missing journal, a prefix, mixed conflicts and an unknown later release. Database type checking, lint and validation of 44 forward migrations passed. Evidence is in `.context/journal-*.log`. No deployed history was inspected.

### Agency domain ownership and routing eligibility · private verification

On 2026-12-14 the private domain API added the authorized agency to individual claims. A mixed list, another agency’s claim for the same hostname and a changed proof during refresh all trigger list recovery before any further changes. Local evidence in `.context/pin-validation-claim-*.log` includes the failing fixture, six passing browser cases, 405 disposable database tests and 541 unit tests. DNS and Cloudflare were simulated.

The [domain workflow](../features/brand-domains.md) uses a separate DNS challenge for each claim. The private owner API can claim, inspect, refresh and revoke. The resolver checks the exact operator mapping, a current verification and a published brand. The proposed table remains outside the migration journal and the HTTP handlers remain outside production routing.

Simulated DNS and Cloudflare checks and isolated PostgreSQL tests covered malformed hosts, conflicting records, separate TLS and routing states, foreign sessions, concurrent claims, ownership changes, stale responses, expiry, revocation and transfer. Local verification passed 507 unit tests and 394 integration tests across database, services and HTTP API, plus type checks, lint and the Workers import boundary. Evidence is in `.context/brand-domain-*.log`. No external domain was provisioned or queried.

### Agency domain dashboard · private verification

The [owner dashboard](../features/brand-domains.md) lists open claims, displays DNS instructions and shows ownership, routing, hostname and TLS checks separately. It reloads saved state after a lost response without replaying revocation. The dashboard flag defaults to off. The private routes and proposed schema remain isolated from production.

The list endpoint initially returned 404. Local verification passed 782 unit tests, 266 service and 112 API integration tests on disposable PostgreSQL and 16 browser checks on desktop and mobile. These covered pagination, revoked cursors, permissions, switching agencies, expiry and a lost revoke response. The overflow check measures the card and each DNS value separately from the page divider. Type checks, lint, the Workers boundary and the Next build passed with local workerd warnings. Logs and screenshots are in `.context/domain-panel-*`. Browser checks used fixtures. Real sessions and live domains remain unverified.

### Agency domain renewal · private verification

Worker and Node maintenance can [recheck previously verified bindings](../features/brand-domains.md#scheduled-verification) using a shared lease. The job defaults to off. A regression test caught a failed manual check carrying renewal over to a replacement record. Retries now require the same hostname record, target and zone. The proposal adds a due time and an index outside the deployed migration history.

Local checks passed 492 unit tests and 380 integration tests on isolated PostgreSQL, plus service and API type checks, lint and the Workers boundary. Tests exercise concurrent runs, transient outages, lost ownership, a changed provider record, scheduler configuration and revocation during a lookup. Evidence is in `.context/recheck-*.log`. Real DNS, provider access and scheduled capacity remain unverified.

### Custom-domain welcome and sign-in handoff · private verification

The [dedicated Worker](../features/brand-domains.md#custom-host-welcome-and-sign-in) serves a public welcome page and rechecks the current brand and claim before redirecting to central sign-in. The entry point has no public routes or production bindings. Tests covered simultaneous agencies at the same path, edited brands, transferred and revoked domains, conflicting authorities, missing configuration and attempts to supply a return destination.

Local checks passed 737 unit tests, 381 disposable PostgreSQL integration tests, three type checks, lint and the Workers import boundary. The API suite exposed a fixed-window test that could cross a minute during the request loop. A controlled clock now verifies both rejection and reset. Desktop and mobile fixtures passed 15 checks with one desktop-only workspace switch skipped on mobile. A Wrangler dry run and local Miniflare test of the bundle confirmed 404 for unknown hosts, 200 for a verified welcome page and 303 to central sign-in. The edge fixture paired the HTTPS authority with the matching Host, using temporary PostgreSQL views. Logs and screenshots are under `.context/ingress-*`. Live TLS, provider callbacks and real authentication remain unverified.

### Provider-bound connection returns · 2026-12-14

New OAuth attempts name the initiating provider in signed state. A failing regression reproduced a Threads attempt reaching the Facebook adapter. Callbacks and destination pickers now reject a mismatched provider. The [opt-in browser flow](../features/brand-domains.md#provider-connection-returns) binds a workspace to a verified brand and claim, consumes the attempt once and returns only an opaque fingerprint on success. The receipt table is part of the private proposal. The operator mapping defaults to off.

Local verification passed 737 unit tests, 269 service and 114 API integration tests, 17 browser checks, three type checks, lint and the Workers boundary. One desktop-only switcher test was skipped on mobile. A simulated Threads exchange covered concurrent callbacks, replay, downgrade, revocation before and during exchange, an unchanged account after mid-flight revocation and a return page without account details. The compiled Worker served the return page and central sign-in redirect in local Miniflare. Evidence is in `.context/return-*`. Real OAuth, destination-picker return journeys, custom credentials and deployment remain open.

### Branded destination selection · 2026-12-14

The [destination picker](../features/brand-domains.md#choosing-a-destination) shows the verified agency brand for Facebook, LinkedIn and Google Business and returns to the verified domain after saving. Existing CLI, MCP, transfer and onboarding paths stay central. A new encrypted envelope binds all choices to the exact signed attempt. Pending selections using the previous format may require a restart during rollout.

Two failing provider tests showed that LinkedIn and Google Business accepted another attempt from the same principal. Both now reject it. Simulated Facebook and isolated PostgreSQL tests covered invalid choices, two simultaneous saves, a revoked claim and selection mismatch. Browser checks covered all three branded selectors, an exact return without a referrer, and stopping when the return address changed.

Local verification passed 1,211 unit tests, 384 PostgreSQL integration tests, 38 desktop and mobile checks, four type checks, lint, the Workers boundary and a Next production build with local workerd connection warnings. Two desktop workspace cases were skipped on mobile. Evidence is in `.context/picker-*`. Real provider grants, published DNS and production deployment remain unverified.

### Instagram comparisons and Meta media pagination · 2026-12-14

Instagram rankings cover up to 50 unique recent posts and Threads rankings cover up to 10. The reader stops when it has the requested sample or the provider has no next page. An unfinished sample after ten pages or a missing or repeated continuation cursor fails before post metric requests. The reader strips queries and fragments from direct post links and omits unrelated URLs. Earlier cached rankings for these two providers expire separately.

The analytics service checks daily and aggregate counts, ranked post identities and publication times before caching or emitting completion events. An invalid cached component is unavailable for stale fallback. The service fetches a replacement while retaining other valid components. Local evidence is in `.context/meta-ranking-*` and `.context/x-auth-rank-*`.

Instagram comparisons that cross the 90-day history boundary now retain available daily reach and follower observations. Full-period totals stay unavailable with `outside_history`. The reader skips totals requests for clipped periods and makes no requests for expired periods. Instagram and Threads reject conflicting post timestamps or formats across pages before requesting post metrics. Meta metric responses reject negative, fractional and unsafe counts.

Six regressions failed before the fix. The API and services passed 498 unit tests, 384 isolated PostgreSQL tests, both type checks, changed-file lint and the Workers boundary check. See `.context/meta-*` for local evidence. Provider comparison still requires an authorized account.

### Meta campaign settings · private verification

Choose **Campaign settings** and **Load campaigns** for a linked Meta account. The private `POST /v1/workspaces/:workspaceId/advertising/meta/campaigns` endpoint accepts the account ID, grant ID and an optional cursor, without dates. It returns up to 25 [campaigns](https://github.com/facebook/facebook-python-business-sdk/blob/main/facebook_business/adobjects/campaign.py) from the selected account per page, including campaigns created outside Delulu. Compare configured and effective status, objective, buying type, bid strategy and budgets in account currency minor units. Missing budgets stay unavailable. Check **Ad set settings** for budgets assigned at that level.

Use the dated **Campaign** report for spend. Current settings cannot establish historical budgets or authorize delivery. Compare settings and pagination with Ads Manager using an authorized account before enabling this private route in production.

The first HTTP regression returned 404. Verification with simulated provider data passed 788 unit tests, 385 disposable PostgreSQL integration tests, 38 desktop and mobile advertising checks, five type checks, lint, the Workers boundary and the example Next build with local workerd loopback warnings. Tests cover grant loss, workspace isolation, foreign and duplicate campaigns, cross-resource cursors, missing values and exact large budgets. Evidence is in `.context/campaigns-*.log`.

### Google Ads campaign settings · private verification

In the Google Ads fixture, open a linked customer and choose **Campaign settings** and **Load campaigns**. The private `POST /v1/workspaces/:workspaceId/advertising/google/campaigns` endpoint takes `customerId`, `grantId` and an optional opaque cursor. The server verifies direct or manager access and checks the saved grant again after each page. Campaigns, dated reports and assets use separate cursors.

The view shows [campaign status, channel and bidding strategy](https://developers.google.com/google-ads/api/fields/v26/campaign) and [budget period, sharing and amounts](https://developers.google.com/google-ads/api/fields/v26/campaign_budget). Amounts arrive as decimal strings in micros. The dashboard displays six decimal places in account currency. Multiple campaigns can reference one budget. Never sum those rows to infer spend. Use the dated report for delivery metrics.

The first HTTP test returned 404. The first desktop check showed that a report with a different manager could appear under the selected customer. The dashboard now checks the customer, manager, account type, status, currency and time zone before displaying Google data. Both Meta and Google dated reports must match the requested level and date range. Before release, compare shared and individual budgets with an authorized test account and check pagination and grant removal. No real account or ad delivery was used.

Local verification passed 794 unit tests, 385 isolated PostgreSQL integration tests, 38 desktop and mobile browser checks, five type checks, lint, the Workers boundary and the Next production build with example settings and local workerd loopback warnings. Evidence is in `.context/gsettings-*.log`.

### Google Ads ad groups and ads · private verification

In the linked customer report, select **Ad group settings** or **Ad settings**. The private `POST /v1/workspaces/:workspaceId/advertising/google/delivery-settings` endpoint takes `customerId`, `grantId`, `kind` (`adGroups` or `ads`) and an optional cursor. The two views have independent cursors. Both use the stored manager route and reject conflicting campaign, group or ad identities. A single ad can appear in multiple groups. Its assignment is identified by the group and ad IDs together.

Compare campaign and group status before interpreting the [ad status and policy review](https://developers.google.com/google-ads/api/fields/v26/ad_group_ad). An enabled ad can have a paused parent. A configured [CPC bid](https://developers.google.com/google-ads/api/fields/v26/ad_group#ad_group.cpc_bid_micros) applies to manual CPC bidding. Use the dated report for spend. Missing bids and policy fields remain unavailable.

The first HTTP test returned 404. Simulated provider tests cover account and grant boundaries, parent mismatches, repeated cursors, duplicates, ad reuse and recovery from a response for the wrong view. Check the queries, omitted fields, manager access, policy results and pagination against an authorized Google Ads test account before enabling the route. No campaigns were changed.

Local verification passed 802 unit tests, 386 disposable PostgreSQL integration tests, 38 browser checks on desktop and mobile, five type checks, lint, the Workers boundary and the Next production build with local workerd loopback warnings. See `.context/gdelivery-*.log`.

### Branded review entry · 2026-12-14

[Review links](../features/brand-domains.md#branded-review-links) now support a verified customer domain. The dialog uses the same URL for create, copy and open. The Worker redirects to a central preview with a signed alias. Views and feedback recheck the domain binding and use the existing share policy. The original token stays off the customer domain.

The missing URL assertion failed before implementation. Isolated tests covered two agencies, a misconfigured host, token tampering, changed policy, expiry, feedback, link replacement, brand edits, domain revocation and central fallback. After correcting a post ID in the two-agency fixture, 387 PostgreSQL tests passed. Local checks also passed 929 unit tests, 26 desktop and mobile browser tests, type checks, lint, the Workers boundary and an example Next build with local workerd loopback warnings. The packed JS SDK and Python wheel verified 84 operations with 38 and 12 tests respectively. Evidence is in `.context/breview-*`. Edge deployment and live signed-in sessions remain unverified.

### Private review sign-in and HTTP routing · 2026-12-14

A request through the HTTP router reproduced a 404 for the original 156-character alias. The Worker now shortens the redirect to 91 characters and the API verifies the signature against the current domain fingerprint. [Private reviews](../features/brand-domains.md#branded-review-links) can display the verified agency before sign-in. The browser returns using a single-use tab record. A denied feedback request clears the preview even when an earlier refresh completes later.

Local checks passed 932 unit tests, 387 disposable PostgreSQL integration tests and 37 browser checks. The desktop workspace switcher case skips mobile. Both externally installed SDKs verified 85 operations with 38 JavaScript and 12 Python tests. Type checks, lint, the Workers boundary and the example Next production build passed. Local workerd reported loopback connection errors during the build. Evidence is in `.context/rs-*`. Authentication used fixtures. Live identity and customer-domain checks remain outstanding.

### Signed media upload from external SDKs · 2026-12-14

The [JavaScript](../../packages/sdk/README.md#upload-a-file-before-drafting-a-post) and [Python](../../packages/python-sdk/README.md#upload-a-file-before-drafting-a-post) clients now reserve one file, optionally persist its ID through a caller callback, PUT directly to a configured storage origin and check the completed record. The SDKs send the API credential only to the API. A failed checkpoint, storage redirect, precondition failure or server error stops the workflow. Recovery uses the original media ID.

Both initial import checks failed before the helpers existed. Local HTTP fixtures tested the signed headers, bytes, absence of credentials, wrong origin, failed checkpoint, redirect and receipt mismatches. JavaScript also covered cancellation after reservation. The installed npm package and Python wheel verified 85 operations. All 39 JS and 16 Python tests passed along with JS generation and TypeScript checks. See `.context/media-final-*`. This exercise used simulated reservations, storage and completion. The full API journey with uploaded media, browser CORS and live storage remain unverified.

### Installed SDKs through media, review and reporting · 2026-12-14

The previous JavaScript workflow failed the new media ID assertion because it submitted only text. Both [installed consumers](../TESTING.md#media-in-both-installed-sdk-scenarios) now recover a completed upload from a truncated response and schedule a separate PNG through the API. The approved attachment reaches the worker with its alt text. Replaying the captured job invokes the simulated publisher once. A reader links the receipt to synthetic Threads insights.

The packed JS workflow and 117 Python-enabled HTTP integration tests passed on disposable PostgreSQL. Both package type checks, 512 API and service unit tests, lint and the Workers boundary passed. See `.context/journey-*`. The test uses a seeded connection, loopback storage, a captured job and simulated provider responses. It leaves real OAuth, storage acceptance, scheduled alarms and live publication unverified.

### CLI upload recovery and hosted MCP media lookup · 2026-12-14

The CLI previously sent the video twice after losing a completion response and labeled pending records ready. It now checkpoints the accepted PUT before completion and verifies the returned ID and status. The [CLI guide](../../apps/docs/content/docs/cli/commands.mdx) covers retry limits. [Hosted MCP](../../apps/docs/content/docs/mcp/tools.mdx) now supports workspace media pages and status checks with `posts:read`. Files created together use their ID to break pagination ties.

The original hosted tool lookup failed and a batch of eight reservations produced unstable page order. Local checks passed 881 tests across the app, MCP, CLI, API and services, 388 disposable PostgreSQL tests, five type checks, lint, the Workers boundary, CLI and MCP builds and documentation link checks. See `.context/media-*`. The grant tests used simulated introspection. A transfer interrupted before its journal checkpoint may still need a new PUT.

### Public API reference and SDK agreement · 2026-12-14

The original documentation generator listed 175 operations across 139 paths. The public SDK contained 85 operations across 67 paths. The HTTP test confirmed that the API’s own OpenAPI document also included private groups. The [shared publication policy](../../packages/contracts/src/group-audience.mjs) now selects groups before schema reflection for the SDK, docs site, HTTP document and Scalar. Application handlers still register the complete contract. Route visibility in reference material does not grant access.

Local checks covered the full HTTP document’s paths and components, Scalar exclusions, application authentication, SDK policy mutation tests and the built docs site’s paths, components, tags and links. The 45-page site now documents 85 operations in 15 groups. All 39 JS SDK tests, 204 API unit tests, 16 Python wheel tests and 119 disposable database integration tests passed. See `.context/public-*` and `.context/openapi-*`. Production publication remains separate.

### LinkedIn submission and saved attachments · 2026-12-14

A document and a video could enter review together. The composer and service now check LinkedIn attachment combinations and commentary before review. The editor waits for the saved draft and its media before opening the picker. Desktop and mobile tests removed the video and saved the remaining document with its title and description intact.

Local verification passed 614 disposable database tests and both focused browser cases. Ten-run navigation samples before and after the editor change had 91 requests each. Median posts navigation took 233 ms before and 234 ms after. The analytics median rose from 74 to 82 ms and measured 75 ms on repeat. See `.context/li-submit-benchmark.md` and `.context/li-submit-*.log`. Live LinkedIn publishing remains unverified.

### LinkedIn video covers · 2026-12-14

Members and Pages can attach a workspace cover through the composer or CLI. For a shared TikTok and LinkedIn video, TikTok receives the frame time and LinkedIn receives the selected image. Delulu checks the image against its 8 MiB read limit before sending video parts. The publisher checks part ranges, preserves the provider’s part order and confirms the processed video ID and owner before creating a post.

Local evidence in `.context/li-*` covers 845 passing package tests with one skipped, 102 disposable PostgreSQL worker tests, 10 desktop and mobile browser cases, four type checks, the Workers boundary and links across 45 generated pages. Recovery after acceptance reused the receipt without another upload or post. Live grants and thumbnail display still need verification for both author types.

### LinkedIn processing recovery · 2026-12-14

A worker with an expired lease can resume a finalized LinkedIn upload while the video processes. The checkpoint binds the video and cover keys, post, connection, author, account type and visibility. A separate marker must be saved before dispatching the create request. An uncertain create requires reconciliation. Partial transfers before finalization still lack restart support.

The provider test simulated losing the lease before creation. The database test seeded an expired processing lease and verified one status check, zero transfers and one post across recovery and receipt replay. Results in `.context/li-resume-*` include 496 passing package tests, one skipped and 103 passing worker integrations.

### LinkedIn audience and resharing · 2026-12-14

Members and Pages can prevent resharing through the composer, CLI, MCP, API and generated clients. The CLI rejects invalid LinkedIn audience selections before media transfer. Draft edits retain omitted settings. Explicit changes to resharing produce distinct retry keys. Recovery matches the saved author restriction on processing and accepted receipts. Earlier revisions without that field retain the previous default.

Local checks in `.context/reshare-*` covered 1,554 passing package tests with one skipped, 492 disposable database tests, 10 desktop and mobile cases, 39 JavaScript SDK tests and 16 Python wheel tests. Nine package type checks, lint, the Workers boundary, builds and links across 45 generated pages passed. The local Next build emitted a workerd loopback warning. Confirm provider enforcement on reviewer accounts before rollout.

### Ordered CLI threads and Threads controls · 2026-12-14

The [CLI](../../apps/docs/content/docs/guides/publishing.mdx) accepts a JSON document with two or more ordered segments for Threads, X and Bluesky. Media references use workspace IDs and support per-attachment descriptions. File contents and platform choices participate in retry identity. To edit in place, keep one group and the same segment count. Omitting media preserves saved attachments. An empty list removes them.

Threads targets support reply audience, topic and custom preview in the CLI and in MCP create, review and edit calls. Preview validation checks the first segment of the selected group. Local evidence in `.context/threads-*` includes 172 passing client, CLI and MCP tests, 492 disposable database tests, three type checks, the Workers boundary and links across 45 generated pages. The built stdio server exposed all three settings on all three tools. These checks used simulated provider responses. Live account eligibility and rendering remain unverified.

### Review of delivery settings · 2026-12-14

The reviewer can inspect the selected X reply or quote source, audience, poll and article title alongside a newer draft. Desktop and mobile browser fixtures cover the preview.

On disposable PostgreSQL, changing a reply parent, time or content group or removing a destination previously allowed approval. Submission and approval now lock active targets and compare them with the selected revision. Tests cover conflicts before submission, pending reviews with no jobs queued and successful approval after restoring both destinations. No live publishing was involved.

### X reply publishing · 2026-12-14

The [composer, CLI, MCP and public SDKs](../features/twitter-publishing.md) accept an explicit X reply target. A resumed thread continues under its last accepted segment. The optional `twitter-reply` verification case needs an eligible parent and separate authorization. No inbox or conversation reader is involved.

Deploy the updated publishing worker before exposing the new field to callers. Earlier versions can ignore an unknown parent and create a standalone post. Verify the API, worker and editor agree on the saved parent before enabling clients. Local evidence in `.context/x-parent-*` includes desktop and mobile screenshots, contract round trips, simulated X requests, recovery and disposable PostgreSQL. Live access and placement remain open.

### X release verification · 2026-12-14

[PV03](launch-provider-acceptance.md) now includes optional GIF, poll, quote and native Article cases. Existing X manifests require explicit account selection. The verifier checks the profile before publication and validates the stored segment or Article receipt and root URL on replay. Offline fixtures reproduced the ordinary post limit blocking long Articles and a GIF passing as a still image. See `.context/x-manifest-*`. Provider eligibility and live delivery remain unverified.

### X polls and reply controls · 2026-12-14

The composer, API, SDKs, CLI and MCP support polls and verified or subscriber reply restrictions. The first post carries the poll. Recovery resumes the thread without posting that poll again. Validation rejects incompatible first-post attachments, quotes and articles.

Local evidence in `.context/xpoll-*` includes 1,572 package tests passing with one skipped, 494 disposable database tests, 14 browser checks, 39 JavaScript SDK tests, 16 Python SDK tests and production builds of the app and docs. The worker fixture now guards HTTP before the X SDK binds fetch. Two earlier synthetic requests with a dummy token may have reached X. No successful live publication was observed. The guarded suite verified the serialized requests locally. Provider access and live rendering remain unverified.

### YouTube paid placement · 2026-12-14

Creators can declare paid product placement separately from synthetic content and audience settings. The composer, CLI, MCP, API and SDKs preserve the difference between no declaration, yes and no. The publisher includes the [YouTube insert part](https://developers.google.com/youtube/data/reference/rest/v3/videos/insert) only when the creator supplied a declaration. Local tests cover the upload request, a restart within the same session and edits to a selected revision.

The mobile check caught the settings sheet intercepting option taps. Shared select menus now open above the sheet. Evidence under `.context/yt-paid-*` includes 34 desktop and mobile browser checks, 494 disposable database tests, 1,577 passing package tests with one skipped, 55 SDK checks and links across 45 built pages. Live channel behavior remains unverified.

### Pinterest video recovery · 2026-12-14

[Video Pin recovery](../features/pinterest-publishing.md) now checks the post, connection, profile, board, section and video storage key before resuming a media check. The publisher rechecks the profile returned with the current access token after lock acquisition. The worker rejects mismatched and legacy unfinished uploads for reconciliation. Existing final Pin receipts remain readable. A worker result that conflicts with a saved Pin ID or destination cannot complete delivery.

The disposable database test exercised an expired lease through the publisher with simulated HTTP. A matching upload produced one media check and one Pin across two worker runs. Six unsafe cases stopped before dispatch. Local evidence under `.context/pin-owner-*` includes 1,159 passing backend tests with one skipped, 499 database tests, five package type checks and the Workers import check. No live account was used.

### Account coverage and analytics receipts · 2026-12-14

The app now shares a complete account list per workspace across publishing and analytics. Each additional page is fetched only when needed to complete the list. A duplicate, unexpected offset, changed total or stalled page fails the lookup so consumers never receive that partial result. A ranked post with a matched delivery shows its platform post, workspace post and target IDs even without a public link. Opening the receipt makes no request. Dates follow the reporting time zone.

Local evidence under `.context/insights-*` covers 426 package tests, 78 passing browser checks with two skipped and links across 45 docs pages. The 102-account fixture read offsets 0 and 100 once each across analytics and the composer. In ten built fixture runs per version at 4× CPU slowdown and 150 ms fixture latency, median analytics navigation stayed at 83 ms and total requests stayed at 90. Decoded JavaScript grew by 2,417 bytes. These measurements cover the local fixture only.

The account API reads the rows and total in a single PostgreSQL statement per page. Concurrent edits between pages can still change the list. Disposable database checks cover tied creation times, inactive and foreign accounts, authorization filters and empty offsets. A warm analytics report hides an ambiguous receipt and restores the unique match after soft deletion without refetching provider metrics. Local evidence under `.context/accounts-snapshot-*` includes 308 service unit tests and 500 database tests across worker, services and HTTP API.

### Workspace post pagination and credential boundaries · 2026-12-14

The PostgreSQL test reproduced unstable pages for equal creation times. The listing now uses ascending post IDs to break ties and reads the filtered page and count together. Target hydration still happens separately. The JavaScript and Python iterators in the [API guide](../../apps/docs/content/docs/api-reference/index.mdx) reject a malformed batch before yielding any of its posts. They track IDs across pages and allow an early exit. Concurrent edits across requests can still preserve totals and evade detection.

Both installed clients listed a simulated publication with a viewer credential restricted to `posts:read`. A separate test reproduced four unnecessary credential lookups on public brand and guest review calls. JavaScript now omits those credentials like Python. Verification under `.context/post-pages-*` includes 51 JavaScript SDK tests, 25 installed Python tests, 52 shared client tests, the installed JavaScript approval scenario, 122 API and 280 service integration tests with disposable PostgreSQL, and 45 generated documentation pages with valid internal links.

### SDK destination selection · 2026-12-14

Both installed SDKs now select the only Threads account after 100 other accounts before uploading media, submitting for review, approving, executing twice with a single simulated publish and matching analytics. The JavaScript package generates its traversal from the same source as the app, CLI and MCP. Both helpers keep an optional authorization filter across requests and fail on inconsistent pages. Account changes between requests that preserve the count can still escape detection.

Local evidence under `.context/page-sdk-*` includes 42 JavaScript SDK tests, 18 installed Python tests, both external consumer flows on disposable PostgreSQL, 119 Python-enabled API integration tests including that flow, 381 client, CLI, MCP and API unit tests and links across 45 docs pages. The packages were installed locally without a registry release or live provider access.

### Delivery checks with posts:read · 2026-12-14

The public SDKs expose `getDeliveryTarget` and `get_delivery_target` to read a selected target without analytics access. Both verify the workspace, post, revision and target. JavaScript and TypeScript consumers can now import `deliveryReport` directly. Both SDKs keep the receipt and omit metrics when multiple ranked entries match.

External JavaScript and Python consumers used a viewer key with only `posts:read` after a simulated publish. They read the published target, got HTTP 403 on the insights request and made zero provider calls before a separate reporting key obtained the match. Local evidence under `.context/target-sdk-*` includes 45 JavaScript and 20 Python SDK tests, 204 API unit tests, 119 database integration tests with the installed Python wheel, the installed JavaScript flow and links across 45 pages. No provider access or package release was needed.

### LinkedIn hashtags · 2026-12-14

The shared publisher formats standalone Unicode hashtags in commentary for members and Pages. URLs with fragments, numeric issue references and raw mention syntax remain literal. The [acceptance matrix](launch-provider-acceptance.md) describes the separate opt-in `linkedin-text` check. Rendering and click behavior still need live verification.

Four fixture assertions reproduced the escaped hashtags. Local evidence under `.context/linkedin-tags-*` covers 515 provider tests, six worker manifest tests, 110 disposable database tests including video restart and acceptance recovery, two package type checks and links across 45 pages. The production-account test stayed disabled.

### LinkedIn article cards · 2026-12-14

Members and Pages can attach an authored URL, title and optional description to a post. A single image becomes the thumbnail and its description supplies alt text. The composer, approval dialog, CLI, MCP and generated clients use the same target settings. Submission checks the attachment in the workspace. Receipt recovery checks the saved card fields before accepting a confirmed ID. Image and document uploads now validate their registration URLs and asset types before transferring bytes.

Evidence under `.context/li-card-*` includes 38 passing desktop and mobile checks, 502 disposable database tests, 519 provider tests, 65 public SDK tests and links across 45 pages. The worker resumed after simulated Page acceptance without another create. A member fixture checked the article payload with thumbnail and alt text. Both installed SDKs also passed their existing Threads journey. The live matrix remained off. Article rendering, destination and thumbnail behavior on LinkedIn still require authorized member and Page checks.

### LinkedIn polls · 2026-12-14

Members and Pages can draft organic polls through the composer, CLI, MCP and SDKs. The approval view shows the question, voting order and duration. Delivery rejects mixed attachments before upload. Recovery compares the saved question, choices in order and duration before attributing a receipt.

Local evidence under `.context/li-poll-*` includes 42 desktop and mobile checks, 503 database tests, 521 provider tests, both installed SDKs and links across 45 docs pages. The simulated Page publish recovered after acceptance with one create. A member fixture verified the restricted audience and resharing controls. Live member and Page verification remains pending under [PV04](launch-provider-acceptance.md).

### LinkedIn reshares · 2026-12-14

The composer, CLI, MCP and SDKs accept an original LinkedIn share or ugcPost URN with commentary. The composer also accepts a matching feed link. Reviewers can open the original. Reshare permission on the new post stays independent. A changed source invalidates recovery and a create returning the parent ID requires reconciliation.

Evidence under `.context/li-reshare-*` covers 46 desktop and mobile checks, 504 database tests, 524 provider tests, both externally installed SDKs and links across 45 docs pages. The member fixture checked the restricted audience and the Page fixture recovered after acceptance with a single create. Nine manifest tests passed with the live suite disabled. Article, poll and reshare cases require explicit selection. No live provider checks were run.

### Signed-in LinkedIn audiences · 2026-12-14

Member posts can select all signed-in members separately from first-degree connections. The approval dialog shows the selected audience. Restricted Page drafts retain their original visibility and require an explicit change before review or scheduling. The worker resumes member video processing with the same audience and rejects inconsistent create receipts.

The legacy importer previously converted a scheduled target with `LOGGED_IN` to `PUBLIC`. The regression is recorded in `.context/li-audience-red.log`. The importer now preserves the target and stops if it cannot safely interpret LinkedIn settings. An isolated database check verified that a rejected second import left the restricted target and ID intact. This is independent of the deployed migration journal reconciliation.

Evidence under `.context/li-audience-*` covers 50 browser checks, 506 worker, service and HTTP integration tests, 37 importer unit tests and 6 importer database tests, both installed SDKs and links across 45 pages. Live audience enforcement still needs the separately authorized PV04 check.

### LinkedIn member and Page mentions · 2026-12-14

The composer supports explicit person and organization URNs and a choice of repeated names. The CLI, MCP and SDKs accept ordered UTF-16 offsets, names and URNs. Approval highlights the selected occurrence. The service and publisher validate the target caption before submission and upload. Recovery compares the recipient, name and position with the confirmed receipt.

Local evidence under `.context/li-mention-*` covers 54 browser checks, 508 database tests, 530 provider tests, 10 manifest tests, the installed SDKs and links across 45 pages. The Page fixture recovered a post with two mentions after simulated acceptance. A regression test reproduced partial words becoming hashtags beside a mention and now passes. The separate `linkedin-mentions` case remained off. Live name matching, recipient identity and rendering still require an authorized check.

### TikTok media selection and interrupted uploads · 2026-12-14

The [submission checks](../../packages/core/src/publishing/tiktok.ts) validate each attachment, caption, photo title and paid audience before review or scheduling. A fresh publisher request rejects incomplete selections. After TikTok accepts an upload, the [worker](../../packages/worker/publish-target.ts) can poll its saved operation even when the source file has disappeared. Skipping media preparation requires a single segment and matching post, connection, creator and privacy. Rejected operations still require the original media before a new submission.

The local [worker case](../../packages/worker/publish-target.integration.test.ts) failed before the fix because no request reached the status endpoint. It now records one status request, no creator lookup and the returned public post ID. Live verification remains open.

### TikTok publishing controls · 2026-12-14

A worker recovering a TikTok creator handoff after lease expiry or job exhaustion now preserves the instruction to finish or discard it in TikTok. The target remains failed with retries disabled and no published ID, even after media removal. If an older handoff or rejection conflicts with a saved success, the worker requires reconciliation. A matching completed receipt still recovers. Local evidence in `.context/tiktok-handoff-*` includes four reproduced failures, 156 passing worker integration tests on disposable PostgreSQL, 606 provider tests and 19 offline manifest checks. Real publishing stayed disabled.

New TikTok targets require an explicit audience. Bulk uploads use one set of settings per creator across the selected videos. The CLI and MCP expose creator restrictions and preserve omitted settings on edit. Approval shows the selected audience, interaction choices and commercial and AI disclosures. Existing saved audiences remain unchanged.

Local evidence in `.context/tiktok-*` includes the original public fallback, opt-in regressions, 60 desktop and mobile checks, 531 provider tests, 508 database tests, 51 client tests, 118 CLI tests, 27 MCP tests, 253 app tests and a link check across 45 generated pages. Live publishing stayed disabled. See [PV05](launch-provider-acceptance.md) for outstanding provider checks.

The legacy importer now stops when a TikTok audience is absent or invalid, even if the generic post says public. A malformed per-account setting cannot fall back to an older choice. All 42 importer unit tests and six isolated database tests passed, including unchanged pending delivery after a rejected import.

### YouTube recovery and private verification · 2026-12-14

New upload sessions save the original byte count alongside the post, connection and channel. After a lost response the worker probes YouTube before requesting the source again, honors upload backoff and stops if partial media changes size. Older sessions still need the source size. The importer preserves YouTube titles and tags separately from descriptions and rejects malformed explicit visibility settings.

Local tests in `.context/yt-recovery-*` cover lost responses, restart, private receipt validation, and imports into isolated PostgreSQL. The optional `youtube-private` case stays outside the default matrix. After separate authorization, replace both example media URLs or omit the optional thumbnail, review the disclosures and use a private video. Reuse the same run ID and manifest to check processing on a saved receipt without another upload. No live provider check was run.

### Threads sequence validation · 2026-12-14

The publisher checks every unsent segment before creating the first container. A blank segment, overlong caption or missing or invalid attachment URL stops the sequence. A valid saved receipt lets the publisher skip earlier media and continue from the previous post. Imports preserve reply controls, topic and preview link, reject malformed or mismatched explicit settings and retain the existing default when settings are absent.

Six provider regressions and three importer regressions failed before the fix. Local evidence in `.context/threads-preflight-*` covers 559 provider tests, 508 worker, service and API database tests, 53 importer unit tests and six isolated importer database tests. The failed import left existing pending delivery unchanged. Live access, labels and provider rendering still need authorized verification.

### Pinterest section membership and imported titles · 2026-12-14

Before uploading or creating a Pin, the publisher checks the selected section on its board. The lookup follows bookmarks across empty pages, stops on a repeated cursor and shares a 30-second deadline across pages. A removed section cannot silently become a board-only Pin. Confirmed receipts remain recoverable without another section lookup. The legacy importer keeps Pin titles separate from descriptions and stops on malformed explicit destinations.

Local fixtures under `.context/pin-*` cover missing sections, permission loss, rate limits, pagination, mismatched accounts, restored receipts and mixed-platform imports. Live collaborator access and actual Pin placement remain unverified.

### Bluesky receipt ownership and worker concurrency · 2026-12-14

New Bluesky checkpoints include the post, connection, author DID and segment count. Reclaiming an expired job requires a matching partial sequence with no in-flight create. The worker checks a saved execution result against the root receipt. Imports stop on malformed explicit references or language settings. Complete legacy sequences remain readable. Remove legacy handling after older jobs are reconciled.

A competing-worker regression reproduced a deadlock between the workspace stats trigger and the worker’s billing lock. Lease acquisition now skips locked posts and targets and requests a fresh read after one second. It does not increment the target attempt counter while waiting. The local worker suite covers both lock conflicts, concurrent recovery, changed identity and conflicting outcomes. Evidence is in `.context/bs-deadlock-red.log` and `.context/bs-ownership-*`. No deployed database or live Bluesky account was used.

### Selected destinations before dispatch · 2026-12-14

On disposable PostgreSQL, changing the delivery account or X reply parent after selection reached the test publisher. The worker now checks the stored plan before dispatch and refuses a mismatched destination, content group or settings. It reads the current due time separately because an approver can move a missed slot.

Before claiming a target, the worker rechecks the delivery inputs under lock. Tests cover concurrent schedule and settings changes, a rescheduled target that is due, and the existing database protection against replacement during upload. Legacy revisions without a stored plan retain the lease checks but cannot be compared with an original destination snapshot.

### Worker and provider receipt consistency · 2026-12-14

**Combined verification.** Local tree `91ebb6d0` joined #283 at `6102a05f`, the full channel stack through #315 at `18f649f7` and #320 at `b2b7d30c`. A new disposable database applied migrations through 0048 and reported zero pending on rerun. All 39 typecheck tasks and 21 test tasks passed. Both installed SDKs verified 101 operations. Two API scheduler fixtures used placeholder LinkedIn successes missing a valid URN or connection. They now supply the publisher’s post and connection IDs and a valid share URN. A separate test verifies a different connection cannot produce a success webhook. With the corrected fixtures, 124 combined API integration cases passed alongside 17 database, 315 service, 169 worker and six importer integration tests. Evidence is in the local verification worktree `/tmp/delulu-stack-6102a05f/.context/`. No deployed journal was inspected.

The fresh 0048 database and a second disposable database upgraded from 0044 after a rerun produced identical journal, column, constraint and index reports. Their SHA-256 was `32293f3d2cac88f5b4f3b1eca4e320c9ccaee58ee81e0c9a0e117c1db7db58e0`. Combined desktop and mobile fixtures passed 378 cases with eight existing skips. The subsequent routing patch passed 274 combined app tests and a production build with synthetic self-host settings. See `upgrade.log`, `browser.log`, `combined-app.log`, `next-discovery.log` and `mcp-discovery-final.log` in the same evidence directory.

Recovery now checks legacy X and Threads segment IDs and X Article publication IDs even when a worker saved a success. LinkedIn and Farcaster results must match the selected post, connection and any existing provider receipt. A missing final receipt can still recover from a matching worker result with a valid remote ID. A saved LinkedIn video create also needs matching owner and audience settings. A platform mismatch blocks recovery.

Four unit regressions initially failed. Disposable PostgreSQL checks cover repeated delivery of matched and contradictory LinkedIn and Farcaster jobs, including the remote ID and a single completion event without another provider call. See `.context/publication-consistency-*` for offline evidence. These tests do not validate live provider permissions.

### Thread recovery after media removal · 2026-12-14

Threads previously accepted a scheduled reply with 21 attachments. The composer and submission service now check every segment for text, empty replies, ready workspace media and the 20-item limit. The publisher shares those limits. Incomplete drafts remain editable.

Threads, X and Bluesky previously failed to resume when an accepted root lost its media. The worker now resolves attachments for pending segments only when receipts identify the same post, account, connection and segment count. Missing media on a pending reply still stops delivery. A partial checkpoint without ownership evidence cannot reclaim an expired lease.

With simulated providers, 1,315 backend and 258 app unit tests passed, along with 569 disposable PostgreSQL tests, 36 browser checks and links across 45 documentation pages. The live account test stayed skipped. See `.context/thread-sub-*.log` and `.context/prefix-red-*.log`.

### Facebook Page formats and verification · 2026-12-14

The scheduler previously accepted a photo mixed with a Reel, and the composer missed an incompatible document. Submission now checks the ready media in the workspace against the same album and video rules as the composer and publisher. Drafts remain editable. Seven [Page verification cases](launch-provider-acceptance.md#social-status-notes-audited-2026-12-10) require explicit selection. They check the Page ID before publication and the saved receipt after delivery. Reusing a Page run with changed input fails closed.

Local checks passed 1,314 backend and 257 app unit tests, 564 disposable database tests and 58 desktop and dark mobile browser cases. The production-account test stayed skipped. The manifest and simulated worker tests cover separate parts of the verification flow. See `.context/fb-media-*.log` and `.context/fb-case-*.log`. Actual Page permissions, delivery and rendering remain unverified.

### Instagram Trial Reel media changes · 2026-12-14

An image scheduled with Trial Reel enabled previously reached the regular feed container request. The composer, submission service and publisher now require exactly one video. Drafts can retain the setting after a media change, and the switch lets the author turn it off. The service checks ready media in the target workspace. The opt-in verification runner also rejects a Story or Trial Reel configured as an ordinary Reel.

Local checks passed 1,309 backend and 256 app unit tests, 563 disposable PostgreSQL tests and 32 desktop and dark mobile browser cases. The production-account test remained skipped. See `.context/ig-trial-*.log` and `.context/ig-case-*.log`. Provider eligibility and visibility remain unverified.

### Migration lint from package scripts · 2026-12-14

The package script previously asked Git for a repository-relative path from inside the database package. It missed all four new migrations on the channel stack. Lint now reads the diff relative to the SQL directory and checks untracked additions too. A temporary Git fixture reproduced missed edits and destructive additions, and now also checks deletion.

Lint passed for 44 migrations here and 48 at `3afee6c9`. Database typechecking, the Workers boundary, 16 database unit tests and 16 disposable PostgreSQL tests passed. See `.context/migration-path-*.log`. The deployed journal still needs reconciliation before the channel migrations can ship.

### Webhook access during provider lookups · 2026-12-14

Revoking a key during a simulated Svix lookup previously allowed replay to return 200. The API now verifies credentials and workspace access again before releasing event or attempt logs or submitting a resend. All three revoked-key cases return 401 and no additional resend occurs. A revocation after submission cannot cancel a provider request.

Five backend typechecks, boundary and lint checks, 1,306 unit tests and 563 disposable PostgreSQL tests passed with one existing worker skip. See `.context/hook-replay-red.log`, `.context/hook-replay-fixed.log` and `.context/hook-replay-verified-*`. Live delivery remains unverified.

### Branded connection recovery · 2026-12-14

A denied browser connection previously returned to the central error page at `ae170b91`. After the fix, a provider error on a signed branded attempt leads to [connection help](../features/brand-domains.md#provider-connection-returns) on the verified host. The API consumes the attempt before returning and ignores any accompanying code. The Worker rechecks the binding and offers workspace and configured support links. Invalid states and revoked domains cannot select a custom return.

The HTTP and Worker regression covers provider mismatch, denied access, replay, conflicting input, revocation and private details. Local checks passed 1,319 backend unit tests with one skip, 571 disposable database tests, 258 app tests and 23 browser cases with one existing mobile skip. Keyboard and mobile checks included the help page. The isolated Worker bundled with Wrangler in dry-run mode. Live sessions, provider callbacks, DNS and TLS verification remain pending.

### Branded agency billing returns · 2026-12-14

Agency checkout still returns to the central billing page. Its private funding response reads the published brand, usage, payment state and current billing membership in one query. The plan panel checks both account and agency IDs before showing the identity, support and legal links or financial controls. Saving a brand invalidates the agency’s funding data. Switching agencies clears the processing message. The payment provider continues to own checkout and the server verifies payment independently of the return URL.

The original service assertion and six browser cases failed. With disposable PostgreSQL and local fixtures, 563 database tests and 1,612 unit tests passed with one worker skip. The agency billing, settings and branding suites passed 47 desktop and dark mobile cases with one existing mobile skip. See `.context/billing-return-final-*`, `.context/billing-brand-*` and `.context/funding-brand-*.png`. No live payment or custom-domain checkout was attempted.

### Advertising approval deadlines · private verification

Meta and Google review panels and audit entries update at the approval deadline and on tab restoration. Google also checks the deadline on activation. A contradictory revocation response clears the decision and asks for a fresh review. The display uses the device clock, so clock skew can affect when controls disappear. The server independently checks permission and expiry.

Four browser cases failed before the fix. App typechecking, 255 unit tests and all 38 desktop and dark mobile checks passed after the change. See `.context/ads-deadline-*.log` and `.context/approval-deadline-expired-*.png`. Tests use the local fixture and exercise the 15-minute boundary without live accounts or spend.

### Advertising approvals on disconnect · private verification

Disconnecting a Google Ads or Meta account now withdraws its unexpired, unused approvals in the same transaction. Replacing a Meta grant withdraws approvals for the accounts that move. The audit records the acting user and time. Stale disconnects leave replacement grants untouched. This operation does not pause ads already running at the provider.

Three API cases originally left pending approvals active. With simulated providers and disposable PostgreSQL, reconnecting two of three Meta accounts withdrew those two approvals and preserved the third. The Google test checked used and expired records. Evidence in `.context/ads-withdraw-*` includes five backend typechecks, 1,306 unit passes with one skip and 562 database passes. No provider calls, campaign changes or spend occurred outside fixtures.

### Analytics cache isolation · 2026-12-14

Disposable database tests deliberately swapped valid cache entries. Before the fix, a request returned counts from another workspace and a ranked post from another account. Operational reads now check workspace and stats version. Reports check the complete lookup key before using fresh or stale data. Daily points may be sparse but must use distinct, increasing calendar dates in the requested half-open interval. Invalid provider periods fail before cache writes or completion events.

The v4 report keys cause a cold read on rollout. With the Instagram fixture each account needed two periods and one ranking. A warm read added zero provider calls. Replacing one period and one ranking caused exactly those two components to refresh. Browser fixtures cover UI regressions only. See local logs in `.context/report-cache-*`. No deployed data or live provider was used.

### Analytics freshness and provider corrections · 2026-12-14

The API fallback previously returned expired entries. A retryable provider failure could also return a day-old report from a cache that retained it. Period metrics and recent media now accept samples less than one hour old as fresh. During a retryable failure they accept samples less than 24 hours old and mark the report stale. Future and malformed timestamps require a new fetch. The in-memory fallback observes per-entry expiry and keeps at most 256 keys, evicting the oldest write first.

The failures reproduced at `d6665ed0`. Local tests cover replacement deadlines, capacity, rate limits, invalid timestamps, credential rejection and a corrected report that produces one completion event before warm reads resume. Backend checks passed 1,317 unit tests with one skipped and 569 disposable database tests. App checks passed 258 tests and 30 analytics browser cases. Browser fixtures cover report presentation and exports. They cannot measure API cache latency or establish live provider accuracy.

### Analytics account identity during renewal · 2026-12-14

The report originally succeeded after a different profile replaced the selected one during token renewal. The service now checks the original profile, LinkedIn target type and Google Business manager after renewal. Disposable PostgreSQL tests verify all three changes stop metric retrieval, cache writes and completion events. Rotating only the token still produces a fresh report. See `.context/report-grant-red.log` and `.context/reports-verified-*` for the failing case and the passing backend suites. Provider totals still require authorized comparison.

### CMS reconciliation after permission changes · 2026-12-14

A remote read could confirm a delivery after the reviewer lost publishing permission or the connection was replaced. Reconciliation rechecks the reviewer after the read. The database update also compares the site, provider, settings, publishing permission and connection timestamp with the original grant. The same comparison protects provider writes. Two disposable database tests in `.context/cms-receipt-reconcile-*` cover a demotion and a one-microsecond grant change. A fresh authorized read can reconcile either case without a second provider write.

### Wix retries and WordPress content verification · 2026-12-14

A saved Wix draft ID could be published after the draft changed. A retry now reads that draft again and checks its identity, unpublished state, selected author, content and cover before the final permission check. Wix edits and new drafts with incomplete body receipts use the same read as reconciliation. A provider edit between the read and the publish request can still race that check.

WordPress write responses with raw fields are checked directly. When the body, title or excerpt is absent the worker rechecks access and requests the edit view for the returned ID. An inaccessible or mismatched post keeps its ID and an unknown outcome. Local evidence in `.context/cms-receipt-wp-*` uses HTTP fixtures and disposable PostgreSQL. Live provider confirmation remains open.

### Shopify and Webflow article receipts · 2026-12-14

An article with a different body could be recorded as published. Creates and updates now compare the returned article with the selected fields and markup using the same checks as reconciliation. Shopify requests the summary, tags and image in the write response. A mismatch with a valid identity keeps that ID and an unknown outcome. Inspect the remote article before reconciling. The disposable PostgreSQL fixture covers duplicate delivery and recovery by ID. Provider-side HTML normalization and image URL rewriting still need reviewer-site verification.

### CMS access between provider requests · 2026-12-14

WordPress, Shopify, Webflow and Wix recheck publishing permissions, billing access, the running claim and the exact destination before creating or updating content. Wix rechecks after saving a draft ID. A disconnect at that point preserves the draft for an explicit retry without sending a publish request. A lost lease leaves the outcome uncertain.

The failing Wix fixture previously sent an extra draft after a reconnect during token exchange. The updated PostgreSQL test covers both boundaries and duplicate worker delivery. Eight client tests cover denied creates and updates. Local evidence in `.context/cms-verified-*` includes five backend typechecks, 1,306 unit passes with one skip and 561 database passes using disposable PostgreSQL. No live CMS requests were made.

### Social publishing after destination changes · 2026-12-14

Six worker regressions reproduced a public write after a Pinterest board section or video lookup, LinkedIn video processing, Farcaster signer verification or a Google Business manager change. All six now stop before dispatch. The worker checks the LinkedIn target type and Google Business manager alongside the profile. Bluesky checks each record before saving its create intent. Token refresh refuses to switch accounts under the lock.

Local verification on the #283 branch used mocked providers and disposable PostgreSQL. All 146 worker integration cases passed within 561 database tests. Five backend packages passed typechecks and 1,298 unit tests with one skip. Biome and the connections boundary passed. A disconnect after dispatch cannot retract a request already sent.

### Video uploads and creator authorization · 2026-12-14

The worker reads the same active connection, profile, workspace, selected revision and attempt used for submission checkpoints before TikTok initialization, YouTube session creation, each video chunk and thumbnail upload. These reads do not rewrite progress or renew a lease. TikTok checks the selected creator again under the token refresh lock. A request already made cannot be recalled.

A lost YouTube response still triggers a probe of the original upload. A conflicting worker result cannot override the saved video ID, channel or job. A thumbnail disconnect leaves the confirmed video intact. Local evidence in .context/video-grant-red.log, .context/video-receipt-red.log and .context/video-final-* uses mocked providers and disposable PostgreSQL. Live grants and provider visibility remain unverified.

### Instagram feed submissions and review approval · 2026-12-14

The API previously scheduled text-only Instagram posts, and approval could queue a target after its selected image disappeared. The editor, submission service and publisher now share the existing caption and carousel limits. The service checks every attachment against ready media in the workspace. Drafts can remain incomplete. [Approval](../features/publication-approval.md) revalidates the selected revision before changing times or queuing jobs, including for delayed reviews. The [database regression](../../packages/services/test/integration/domain-services.test.ts) covers deleted media, recovery and preserved future slots. Live Instagram verification remains open.

### Instagram and Facebook publishing authorization · 2026-12-14

The worker checks the selected revision, attempt, active connection and profile immediately before Instagram publication, Facebook feed creation, Story submission and Reel finalization. A disconnect during upload or processing stops the public write. A request already sent can still produce a receipt. An interrupted Facebook feed request without a confirmed ID requires reconciliation.

Recovery compares the worker result with the original post, connection, profile and provider receipt. Older Instagram jobs with only a worker result require a valid media ID and matching post and connection. Older Facebook feed results require a Page-qualified post ID. Remove these compatibility paths once jobs from workers without those checkpoints have drained.

All four disconnect regressions reproduced with local PostgreSQL and mocked provider calls. See .context/meta-guard-red.log and .context/meta-verified-* for the worker and provider checks. Live permissions, account eligibility and delivery remain unverified.

### Threads and X authorization during delivery · 2026-12-14

The worker now checks the active connection, workspace, profile, selected revision and attempt when recording the intent to publish each Threads or X segment, including single posts and the public step of X Articles. Receipts can still be saved after disconnect. A disconnect cannot recall a request already sent. X also checks that a token refresh still belongs to the selected profile.

Local regressions reproduced a Threads disconnect or profile change during processing and a disconnect after an accepted root. The worker now leaves the root receipt intact and stops before sending the reply. The X refresh regression stopped a replacement account’s credential from reaching the client. Evidence is in .context/threads-grant-*, .context/x-token-*, .context/thread-final-* and .context/threads-guard-*. Provider calls were mocked. Live acceptance remains open.

### Google Business Profile processing and refresh · 2026-12-14

The publisher stops if the connection, provider, managing account or location changes under the token refresh lock. A new post with a missing or malformed photo URL fails before submission. Processing checkpoints bind the post, connection and topic to the account and location in the provider resource name. Earlier checkpoints still permit a read of the exact saved resource. Remove that compatibility path once older processing jobs have drained.

The worker checks the completed receipt against the saved execution result. If the final receipt write failed after a successful poll, the worker can recover a matching saved result without creating another post. Local evidence in `.context/gbp-*` covers updates, events, offers, invalid media, token changes, processing and receipt conflicts. Live location eligibility, project access and grant verification remain outstanding.

### Channel authorization at delivery · 2026-12-14

Telegram at `6972c5f4` checks the bot’s permissions at delivery. Discord at `3acc20c7` also checks workspace publishing access, the connection and the active attempt immediately before sending or editing on both platforms. Slack applies that check to text sends, edits, private file uploads and final sharing. These checks cannot recall a request already sent to a provider.

Before the fix, mocked Discord sent twice after a manual retry and still sent after disconnect or role revocation. Slack attempted operations after disconnect during retry, edit, upload and share. The combined Slack tree `81db49ac` passed all seven regressions, 30 desktop and mobile browser checks, 127 worker, 309 service and 120 HTTP integration tests, plus external JavaScript and Python package checks. Local logs are under `.context/stack315-*`. A disposable PostgreSQL journal advanced through 0048. Keep 0045–0048 on hold pending deployed schema and journal evidence. No live channels were used.
