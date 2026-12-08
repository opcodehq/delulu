# Platform capability roadmap

Research date: 2026-12-07. Repository baseline: `17db0494443a8474ce40c9446299fccce6f87cf3`, including the existing uncommitted transcription work. This document proposes work; it does not record implementation or deployment completion.

Start with the [consolidated delivery plan](delivery-plan.md) for confirmed release scope, implementation order, agent allocation and release gates. This document remains the wider capability inventory.

## Outcome and scope

### Decision authority

The user delegates remaining ordinary product decisions to the documented behavior established by research. Agents research and apply those requirements without re-asking equivalent questions. Preserve explicitly accepted choices, existing individual-user compatibility and the hosted white-label dashboard requirement. Agents own schema, API, infrastructure, migration and testing decisions, with independent review at shared contracts. When documentation is incomplete, investigate and record a reasonable assumption; ask only for a consequential choice specific to this product that the existing instructions and research cannot resolve. Do not turn this planning process into repeated product confirmations.

Deliver a reliable social publishing, engagement and integration platform with consistent behavior across the dashboard, REST API, SDK, CLI and hosted MCP. Confirmed first-release priority (Q10) is full hosted-dashboard white-labeling and complete selected-provider publishing: connection/reconnection, supported formats/settings, scheduling and failure recovery. Analytics and inbox expansion are separate subsequent scope; public API/SDK expansion follows the first-release priority. Existing behavior must remain intact. The first-release providers are confirmed below; the detailed format/operation matrix still requires review. Broader business integrations are explicitly inventoried below as additional product lines.

### Confirmed launch destinations and commercial scope

Q14 confirms these **17 destinations** as the launch target, not as implemented or live-verified availability:

- Social: Instagram, Facebook, X, LinkedIn, TikTok, YouTube, Threads, Pinterest, Bluesky and Google Business Profile.
- Channel publishing: Telegram, Discord and Slack. This does not imply a unified customer inbox.
- Articles: WordPress, Shopify, Wix and Webflow. These require article-specific content contracts rather than social-only post payloads.

Additional destinations remain expansion backlog. Existing supported behavior outside this launch list must not regress. Define formats, significant settings, eligible destinations, grant requirements and operation-specific acceptance for every selected provider. Provider-side approval or access restrictions must be recorded honestly; a source adapter or schema is not proof of live eligibility. The one-to-two-week objective remains an estimate input, not a verified delivery forecast.

The [launch provider matrix](launch-provider-acceptance.md) assigns PV01–PV17 and records draft format/access/operation requirements plus current-source corrections. In particular, X Article/thread and TikTok photo-carousel code already exists; these paths require preservation and end-to-end completion rather than implementation from an assumed absent baseline.

Q15 confirms agency-paid platform access and customer workspaces, with agencies invoicing clients externally. Preserve existing individual subscriptions. Agency-controlled customer checkout, reseller price setting and automated client invoicing are separate later billing scope. Existing billing-owner and quota code needs explicit mapping to agency ownership before implementation; the decision does not automatically make the current billing model sufficient.

Q16–Q18 define [explicit agency/client access and self-service onboarding](agency-access-and-onboarding.md): all/selected customer scope, selectable invitation roles and an explicit sign-off-only Approver. Keep the hosted branded dashboard commitment. Customer hierarchy, remaining workflow policies and their mapping to current workspace isolation must be settled in the foundation contract review.

The [content domain and internal API architecture draft](content-domain-architecture.md) adds the required design gate for new content families, revisions, publication operations and future advertising. Internal contract design precedes dependent implementations even though public API/SDK packaging is later scope. Earlier phase and slice ordering is provisional where it conflicts with these priorities.

This is behavioral capability planning. Exact compatibility with another API's wire format is a separate product decision. Match user workflows, platform-specific options, permissions, delivery semantics and observable results. Endpoint, connector and tool counts alone do not establish coverage.

The source audit is read-only. No test suite, authenticated dashboard, production deployment, provider callback, publishing action, paid API, message or call was exercised in this research. Public documentation establishes reference requirements; inspected local source establishes current implementation evidence. Both require live acceptance before claiming production readiness. A provider app approval, secret, feature flag or deployment may be configured externally and remains unknown here.

### Status vocabulary

- **Present in source:** a concrete implementation path exists; live operation is unverified.
- **Partial:** some behavior exists, but required formats, settings, providers or consumer surfaces are incomplete.
- **Local work:** implemented in the working tree and not established as deployed.
- **Not found:** no implementation in the inspected registered contracts, services, adapters and UI; scoped negative evidence rather than proof that no related code exists anywhere.
- **Access dependent:** provider approval, commercial access, verified credentials or documented availability must be established first.

## White-labeling starts now

White-label architecture belongs in Phase 0, with a branded pilot in Phase 1 and separately gated custom-domain/customer journeys during Phases 1–2. It does not wait for the wider business-platform catalogue. See the [white-label delivery plan](white-label-delivery.md) for ownership, domains, login, mail, provider identity and launch acceptance.

| ID | Workstream | Timing |
| --- | --- | --- |
| WL01 | Brand/agency versus customer-workspace ownership, default configuration, trusted request context and canonical links. | Phase 0 small contract/default-only seam |
| WL02 | Brand owner settings, approved assets/theme and correct rendered UI/metadata with isolation. | Phase 1 central-host pilot |
| WL03 | Verified custom-host ownership, routing, TLS and lifecycle. | Phases 1–2; provider-control-plane evidence required |
| WL04 | Branded login/onboarding/invites/recovery, session policy and safe connect/OAuth return flows. | Design in Phase 0; deliver alongside Phases 1–2 |
| WL05 | Explicit native provider-consent identity and optional agency-owned application registrations. | Access assessment now; provider-by-provider approval gates |
| WL06 | Entity-owned branded email/notification templates, sender identity and retries. | Phase 1 templates; Phase 2 approved senders where promised |
| WL07 | Shares/reviews, metadata, legal/help/error states, billing/canonical links and agreed developer surfaces. | Phases 1–2, independent consumer slices |
| WL08 | White-label entitlement and agency/customer billing policy; additional reseller billing only if chosen. | Decide early; use existing billing for first pilot |
| WL09 | Self-service administration, domain/asset health, revocation, audit, rollout and rollback. | Before self-service white-label launch |
| WL10 | Default plus two-brand isolation, actual auth/host journeys, failure recovery, accessibility and performance evidence. | Acceptance design starts now; repeated on each candidate |

Brand presentation never grants customer-workspace access. Preserve explicit membership, scopes and API issuer trust. Branding an application does not automatically brand third-party consent or payment screens. Full white-label readiness and social-feature readiness are independent release gates.

## Existing foundations to retain

| Capability | Assessment | Evidence |
| --- | --- | --- |
| Typed REST contract and internal TypeScript client | Present in source; 122 endpoint declarations across publishing, administration, analytics, automations, billing and agent domains. This is not a production operation count. | [API assembly](../../packages/contracts/src/index.ts#L49), [client](../../packages/client/src/client.ts#L49) |
| Hosted MCP authentication | Present: token introspection, per-request clients, required authentication and disabled legacy SSE; 16 registered tools provide a publishing/setup subset. | [Hosted route](../../apps/app/app/mcp/route.ts#L25), [tool groups](../../apps/mcp/src/server.ts#L21) |
| Workspace isolation, scopes and roles | Present: membership, credential workspace binding, scope gates, viewer/editor/admin/owner roles. Extend this common gate. | [Access service](../../packages/services/src/workspace-access.ts#L57), [scopes](../../packages/core/src/domain/auth.ts#L11) |
| Reviews and sharing | Present: review queue, content fingerprint checks, approval/rejection/withdrawal, activity and share links. | [Reviews](../../packages/services/src/reviews.ts#L319), [sharing contract](../../packages/contracts/src/sharing.ts#L102) |
| Durable scheduling/execution | Present: persisted intents, transaction witnesses, recovery alarms, bounded attempts and cancellation handling. | [Job executor](../../apps/api/src/durable-job.ts#L36), [transaction receipts](../../apps/api/src/job-runtime.ts#L67) |
| Provider credential lifecycle | Present: encrypted tokens, shared refresh service, advisory lock and reread. Actual provider coverage still varies. | [Connection store](../../packages/db/src/connection-store.ts#L18), [refresh](../../packages/connections/src/services/token-service.ts#L48) |
| Idempotency and billing reservations | Present for specific resources: external post submission ID, CLI journal and transactional quota reservations. Universal write replay semantics remain partial. | [Post service](../../packages/services/src/posts.ts#L449), [journal](../../apps/cli/src/operation-journal.ts#L18), [reservations](../../packages/services/src/quota-reservations.ts#L110) |
| Media and workspace files | Present: upload/complete, import, storage and access controls. External cloud-file APIs are separate work. | [Media contract](../../packages/contracts/src/workspace.ts#L286), [file contract](../../packages/contracts/src/agent-workspace.ts#L402) |
| Inbound provider webhooks | Present: signature verification and delivery deduplication. Customer outbound subscriptions/delivery/replay are not present. | [Ingress](../../apps/api/src/webhook-routes.ts#L197), [delivery service](../../packages/services/src/webhook-deliveries.ts#L19) |
| Telegram/WhatsApp agent channels | Concrete adapters and routing exist. They are not a general customer inbox API; production activation is unverified. | [Provider ingress](../../apps/api/src/provider-ingress.ts#L177), [production configuration](../../apps/api/wrangler.toml#L94) |
| Analytics | Partial: operational counts and cached live insights, with Instagram as the live insights provider and an admin-only dashboard feature flag. | [Contract](../../packages/contracts/src/analytics.ts#L31), [provider restriction](../../apps/api/src/live-insights.ts#L113), [flag](../../apps/app/shell/use-feature-flag.ts#L14) |
| Transcription | Local work adds public Instagram-link resolution to a separate Lambda endpoint. Main REST contract only lists records/usage/checkout. No verified common CLI/MCP invocation or production deployment. | [Contract](../../packages/contracts/src/transcriptions.ts#L32), [Lambda](../../packages/infrastructure/src/transcription.ts), [skill](../../skills/transcribe-instagram/SKILL.md) |

## Fix existing behavior before expanding the catalogue

These are source findings requiring regression tests and fixes, not runtime reproductions performed by this audit.

| ID | Finding and required work | Acceptance outcome | Evidence |
| --- | --- | --- | --- |
| R01 | Reconcile advertised platform capabilities with complete connect/publish paths and UI exposure. Ten publishers are registered; the connect UI offers seven networks. | Every visible capability has an operational provider path; gated and incomplete features are accurately described. | [Registry](../../packages/connections/src/publish-registry.ts#L19), [connect UI](../../apps/app/features/connections/connect-account-header.tsx#L31) |
| R02 | Carry every supported setting through editor state, write schema, persistence, worker mapping and actual provider request. Audit all platform settings with this method. | Round-trip tests and provider-boundary assertions prove a selected setting changes the intended remote behavior; unsupported options are rejected before sending. | [Post actions](../../apps/app/features/publishing/use-post-actions.ts), [write contract](../../packages/contracts/src/workspace.ts#L58) |
| R03 | Implement the selected Instagram Story mode; current single-video container always selects Reels, and photo-carousel code only creates image children. Respect feed visibility and validate mixed media separately. | Story selection produces a Story request, Reel selection produces a Reel, and media combinations are validated and serialized correctly. | [Container construction](../../packages/connections/src/platforms/instagram/publish.ts#L111), [carousel construction](../../packages/connections/src/platforms/instagram/publish.ts#L155) |
| R04 | Respect Pinterest board selection and implement video publishing. Current code selects the first board and only the first image. | A selected board receives the intended pin; image/video formats and destination URLs are preserved and tested. | [Publisher](../../packages/connections/src/platforms/pinterest/publish.ts#L84) |
| R05 | Finish Bluesky authentication and real video/mention behavior before exposing it. PKCE generation/verifier handling is placeholder code; video is treated as image media; mentions use an unresolved identifier. | A supported secure credential flow connects successfully, tokens refresh, video uses the video protocol, and mention facets resolve valid identifiers. | [Authentication](../../packages/connections/src/platforms/bluesky/auth.ts#L40), [publisher types](../../packages/connections/src/platforms/bluesky/publish.ts#L75), [facets](../../packages/connections/src/platforms/bluesky/publish.ts#L193) |
| R06 | Treat Farcaster connection as incomplete until signer approval/persistence exists; keep it gated or finish the end-to-end flow. | Success is shown only after an authorized signer is stored and a cast can be sent. | [Callback](../../packages/connections/src/platforms/farcaster/auth.ts#L14), [connect UI](../../apps/app/features/connections/farcaster-connect.tsx) |
| R07 | Wire composer automation configuration to saved rules and the final published provider media ID. | Enabling an automation creates the intended rule once; publishing, editing, deletion and failure do not silently lose or duplicate it. | [Composer actions](../../apps/app/features/publishing/use-post-actions.ts), [automation contract](../../packages/contracts/src/automations.ts#L114) |
| R08 | Verify YouTube title/tags/age settings, Threads reply control, LinkedIn visibility, Bluesky reply control and Instagram sharing options through the serialization audit. | Displayed controls either survive to provider requests or are unavailable with an explicit reason. | [Publisher registry](../../packages/connections/src/publish-registry.ts#L19), [post settings schema](../../packages/core/src/publishing/post.ts) |
| R09 | Decide whether real-time collaboration is a launch requirement and restore or remove its nonfunctional authorization path. Existing review workflows can continue independently. | Authorized workspace members can collaborate with correct isolation, or the unavailable feature is not presented as active. | [Collaboration route](../../apps/app/app/api/collaboration/auth/route.ts) |
| R10 | Review OAuth code/refresh atomic consumption and coordinate CLI credential refresh. This is a static concurrency concern, not a demonstrated exploit. | Disposable-database races yield one authorization-code winner; refresh rotation and concurrent CLI processes preserve a legitimate successor. | [OAuth flow](../../packages/services/src/oauth-flow.ts#L418), [CLI refresh](../../apps/cli/src/api.ts#L76) |

Additional verified source gaps to include in Phase 0:

- **R11 — bulk retry identity:** the bulk-create API already exists; preserve one operation identity per item so a partial success, timeout or reload cannot republish the successful rows. Exercise one-success/one-failure then retry. [Bulk UI](../../apps/app/features/publishing/bulk-upload/bulk-upload-page.tsx), [post idempotency](../../packages/services/src/posts.ts#L449).
- **R12 — bounded UI reads:** calendar reads stop at a fixed scheduled-post window and post search operates on an initial page. Add true range/paginated reads and acceptance cases beyond those limits. [Publishing feature inventory](../../apps/app/features/publishing), [list API](../../packages/contracts/src/workspace.ts#L36).
- **R13 — analytics semantics:** top posts currently come from at most 25 recent provider items, not a complete period-aligned history; reach is summed by day and follower metric naming needs provider validation. Label sampling/uniqueness honestly until corrected. [Live insights](../../apps/api/src/live-insights.ts#L186), [media sampling](../../apps/api/src/live-insights.ts#L233).
- **R14 — concurrent editing:** whole-graph replacement needs an explicit revision/precondition policy to prevent silent lost updates before collaborative editing is promised. [Post write contract](../../packages/contracts/src/workspace.ts#L58), [replacement](../../packages/services/src/posts.ts#L419).

## Work-package inventory

Work packages below are proposals. A domain's row is a product workstream, not a claim it fits in one ticket. Distinguish documented functional requirements from recommended implementation controls and scope decisions: generalized audit export, custom roles, multi-stage approval, optional report/CSV export and delayed comments require a product decision where public evidence does not establish them. Race safety, tenancy and truthful availability remain engineering acceptance requirements. Split each into the smallest useful end-to-end slice after its access and design decisions are resolved.

### Foundation, reliability and developer surfaces

| ID | Current state | Work needed | Dependencies / exit condition |
| --- | --- | --- | --- |
| F01 | Partial capability metadata | Add operation/provider/surface availability records, required scopes and account types, media limits, beta/blocked reasons and last verified evidence. | R01; publish a maintained capability matrix and reject unavailable operations consistently. |
| F02 | Resource-specific replay | Standardize mutation idempotency keys, payload hashes, concurrent winners, mismatch conflicts, stable result replay and request IDs. | Existing post/journal/receipt machinery; same key and payload returns the same outcome after restart, different payload conflicts. |
| F03 | No general external-operation resource | Model queued/running/unknown/confirmed/rejected/cancelled outcomes, attempts, provider correlation and reconciliation. | F02 and current durable jobs; response loss cannot blindly repeat a remote write. |
| F04 | Inbound webhook handling only | Add customer endpoints, subscriptions, versioned events, transactional outbox, signing, rotation, delivery history, bounded retry and selective replay. | Existing ingress is separate; post outcome produces one logical event and recoverable delivery attempts. |
| F05 | Existing scopes/roles/reviews | Extend read/write/send/spend/admin permissions, per-domain delegation, approval receipts, service credentials and an auditable key-role policy. | Shared workspace gate; wrong-workspace and revoked grants always fail. |
| F06 | Review history and billing records | Add cross-domain audit search/export covering credentials, consent, membership, external effects, approvals and administration. | F03/F05; activity is attributable without exposing token or message contents. |
| F07 | Private internal TypeScript client | Package a versioned external SDK with portable dependencies, declarations, Promise-friendly entrypoints, pagination, retry policies and clean-consumer tests. | Shared API contract; independent install/typecheck and a documented compatibility policy. |
| F08 | Uneven CLI/MCP coverage | Add operation discovery and controlled invocation plus curated common tools/commands. Preserve structured posts/media and safe workspace selection. | F01/F05/F07; behavioral conformance across REST, SDK, CLI and hosted MCP. Avoid registering thousands of tools into every context. |
| F09 | Social-product quotas and billing | Trace API usage charging; extend idempotent metering/reservations, balances, limits and reconciliation to messages, ads, automation runs, storage and calls. | Existing billing service; simultaneous usage and ambiguous provider outcomes cannot double-charge or exceed budgets. |
| F10 | Partial deployment/operational evidence | Verify current scheduler/runtime wiring, secrets, migrations, readiness, callback URLs, logs, metrics, tracing, alarms, restore and rollback procedures. Explicitly resolve production agent-runtime activation, the external scheduler dependency in self-host deployment and shared rate-limit enforcement across self-host replicas. | Resolve runbook/config drift; demonstrate restart recovery, incident diagnosis and a controlled rollout. |
| F11 | Existing HTTP/versioned contracts | Define external API versioning, deprecation, pagination, error codes, long-running jobs, rate/concurrency budgets and status documentation. | F01/F03; errors and retry advice have consistent meanings across surfaces. |
| F12 | Existing tenancy and personal workspaces | Decide agency/customer profile hierarchy, environment separation, account transfers and bring-your-own provider apps/custom connect domains. | Existing workspace model; tenant boundaries, credential ownership and billing ownership are explicit. |

Evidence: [API assembly](../../packages/contracts/src/index.ts#L49), [workspace access](../../packages/services/src/workspace-access.ts#L57), [job receipt checks](../../apps/api/src/job-runtime.ts#L67), [resource wrappers](../../packages/client/src/resources/index.ts#L29), [SDK packaging](../../packages/client/package.json), [MCP tools](../../apps/mcp/src/server.ts#L21), [billing usage](../../packages/services/src/billing.ts#L113), [deployment](../../apps/api/wrangler.toml).

### Social publishing by platform

| Platform | Current source state | Required completion / expansion |
| --- | --- | --- |
| X | Registered publisher and connect UI; thread/quote/reply-policy work exists. | Validate all supported media/thread options end to end; add provider reads, deletion and engagement where permitted; track usage and provider-cost limits. |
| Instagram | Registered; feed image/Reel/image carousel and Trial Reel logic exist; Stories/control propagation and mixed formats incomplete. | Complete Story/Reel/carousel variants, available tags/collaborators/location/cover/feed options, accessibility, comments and account/follower/Story insights, with explicit permission boundaries. |
| Facebook | Registered publisher and connect UI. | Inventory Page post/photo/video/Reel/Story variants and allowed options; complete missing variants, comments, reviews and insights. Do not infer personal-profile support. |
| LinkedIn | Registered; personal and organization target handling exists. | Verify documents, videos, thumbnails, visibility, mentions, polls, reshares, first comments and available format-specific features; add comment/reaction and member/organization analytics with separately verified permissions. |
| TikTok | Registered; creator-info/direct upload paths exist. | Finish supported photo/video formats and privacy/disclosure/comment/duet/stitch options; enforce creator limits and audited-client restrictions; business inbox access is separate. |
| YouTube | Registered upload publisher. | Preserve title, description, tags, visibility, made-for-kids/age settings, thumbnails, categories and playlists where exposed; verify Shorts handling; add comments and channel/video analytics. |
| Pinterest | Registered, absent from connect UI; image-to-first-board implementation. | Finish account connection exposure, board selection/discovery, video pins, link/title/description fields, supported pin options and analytics. |
| Threads | Registered publisher/connect UI. | Preserve reply controls; verify threads, mixed-media/attachment/link behavior and available topic/location/alt-text fields; add replies and insights. |
| Bluesky | Registered but connection and media implementation incomplete. | Complete supported auth, image/video/alt-text/facets, reply/quote/thread behavior, remote deletion and available engagement reads. |
| Google Business Profile | No publisher registration found. | Add OAuth/location selection, updates/offers/events/media as supported, reviews and location performance; expose location-specific availability instead of unsupported per-post metrics. |
| Telegram | Agent channel adapter exists, not general publishing. | Add workspace-owned bot/channel destinations, text/media/albums, buttons and message edits with explicit bot permissions. |
| Discord | No general publisher/connector contract found. | Add bot/install selection, channel messages, embeds, attachments, polls, forum posts, threads and allowed outbound DMs; do not imply inbound DM support without an event path. |
| Slack | No general publisher/connector contract found. | Add workspace bot authorization, channel discovery, message/thread publishing, attachments and inbound-event lifecycle. |
| WhatsApp | Agent/pilot infrastructure exists. | Add customer business-number onboarding, templates, text/media, consent/window-aware sends, delivery receipts, broadcasts and supported flows. |
| Snapchat | Access dependent; no local publisher. | Investigate approved/beta program access before committing a delivery date; implement allowed stories/Spotlight/media and insights only after eligibility is confirmed. |
| Reddit | Access dependent; no local publisher. | Track current API availability and eligibility first. Keep unavailable operations marked blocked rather than treating historical API descriptions as live support. |
| Farcaster | Existing publisher but incomplete connection path; additional local capability. | Retain or finish deliberately; do not count registry presence as a ready connection or remove it merely to simplify a comparison. |

Evidence baseline: [registered adapters](../../packages/connections/src/registry.ts#L23), [registered publishers](../../packages/connections/src/publish-registry.ts#L19), [UI choices](../../apps/app/features/connections/connect-account-header.tsx#L31), [provider-neutral communication contracts](../../packages/communication-providers/README.md), [channel ingress](../../apps/api/src/provider-ingress.ts).

Availability gates: keep Reddit organic and Snapchat organic out of an ordinary approved-provider delivery commitment until access is confirmed; treat Pinterest published-pin editing as a beta-dependent operation. Managed advertiser provisioning needs its own Google/Meta availability decision, with unavailable account types excluded from launch. AppLovin remains a future access investigation. Full named availability evidence is kept in the separate research artifact.

For every platform, explicitly inventory supported post types, media count/dimensions/duration/size/codecs, accessibility, destination selection, account type, per-platform overrides, provider IDs/URLs, processing status, deletion/edit support, retries and disconnected-account behavior. A platform name is not one acceptance test.

Additional provider-native account operations require their own **P01** workstream: remote-post reads/edits/deletes/pins; account groups/destinations/default settings; Instagram audio search, places, tags and collaborators; Facebook/Instagram messaging profiles/menus/ice breakers/handover; Telegram bot commands; Discord member/role/event/thread administration; X search/repost/bookmark/follow; and Google Business location details/media/services/menus/actions/verification. Expose only documented operations for each provider, with explicit scopes and availability. These are not implied by successful publishing.

### Scheduling, authoring and media

| ID | Current state | Required work / acceptance |
| --- | --- | --- |
| S01 | Scheduled per-target posts and durable jobs exist | Add recurring per-profile/account posting slots, timezone/DST behavior, next-free-slot allocation, queue pause/resume/reorder and collision-safe concurrent inserts. |
| S02 | Bulk-create contract exists | Add supported CSV import/export, row validation, previews, resumable jobs, per-row outcomes and safely retryable batches. Reuse bulk services. |
| S03 | Calendar and post UI exist | Remove fixed-window omissions with range queries/pagination, complete search/filtering, drag-reschedule behavior and permission-aware empty/error states. |
| S04 | Thread support varies by provider | Define multi-part/thread creation, ordered outcome tracking, first comments and delayed comments only on permitted platforms; preserve structure across all consumers. |
| S05 | No verified evergreen/content-reuse flow | Implement documented post recycling: weekly/monthly gaps, start/end/count expiry, caption variations and queue interaction; add duplicate-content safeguards, per-network limits, approvals and stop conditions. Release timing can be chosen separately from its inclusion in the full scope. |
| M01 | Upload/import/storage exists | Complete platform-aware media validation, multipart/resumable uploads when needed, thumbnails/covers, metadata/alt text and retention; reuse storage quotas and cleanup jobs. |
| M02 | Some public media tools and local transcription work exist | Add authorized own-channel YouTube caption/transcript reads and distinguish them from arbitrary public-video transcription; inventory each actually supported downloader/transcript/caption operation; add authenticated public invocation, asynchronous status/results, SDK/CLI/MCP exposure and supported-source restrictions. Deploy/test the current transcription work before marking it available. Arbitrary public Instagram-link transcription is additional local product work, not an established requirement of the reference capability set. |
| M03 | Media processing varies by adapter | Add bounded conversion/transcoding/extraction only when provider formats require it, with job cancellation, progress, temporary-file cleanup, budgets and explicit failure. |

Evidence: [post/bulk/media contract](../../packages/contracts/src/workspace.ts#L36), [durable execution](../../apps/api/src/durable-job.ts), [media service](../../packages/services/src/media.ts), [transcription contract](../../packages/contracts/src/transcriptions.ts#L32), [infrastructure](../../packages/infrastructure/sst.config.ts).

### Analytics, inbox and automation

| ID | Current state | Required work / acceptance |
| --- | --- | --- |
| A01 | Instagram-only live provider and operational counts | Add post/account analytics for each permitted network with a capability matrix. Unsupported metrics remain unavailable, never zero-filled as real data. |
| A02 | Limited current/previous insights | Add follower/account demographics, Story/video/YouTube audience insights, Google Business location performance and Pinterest account metrics as provider access permits. |
| A03 | Cache/fallback exists | Add cursor/backfill jobs, series storage, freshness metadata, incremental refresh, provider quotas, disconnected-history behavior and reconciliation. |
| A04 | No complete reporting/export inventory | Add date/platform/account/campaign filters, CSV exports, aggregations and shareable reports with tenant permissions. Define metric semantics and comparison windows. |
| A05 | No general discovery/listening contract | Inventory and add supported remote post reads, mentions, searches, monitoring/tracking windows and authenticity/trend tools. Treat provider access and undocumented algorithms as separate unknowns. |
| I01 | Automation inbox and agent conversations exist | Add customer conversations/messages/comments/reviews as separate workspace resources, normalized provider IDs and pagination; distinguish them from assistant conversations. |
| I02 | Instagram automation ingestion exists | Add supported comment list/post/reply/delete/like/hide operations per provider; normalize webhook and polling ingestion, deduplication, edits and deletions. |
| I03 | Instagram automation private replies/DMs and agent Telegram/WhatsApp send paths exist | Extend existing Instagram sends into interactive customer inbox resources, and add other permitted customer DMs for Instagram, Facebook, TikTok Business, X, Bluesky, Telegram, WhatsApp, Slack, LINE, WeChat, iMessage and SMS. Enforce attachments, send windows, consent, rate and delivery-state differences individually. |
| I04 | No general review inbox API found | Add Facebook/Google Business review listing and replies, including supported reply deletion and location/account constraints. |
| I05 | Automation contacts are partial building blocks | Add customer contacts, identifiers, custom fields, lists/segments, suppression/consent, assignment, labels, search and unread/archive workflows. |
| I06 | Provider ingress foundations exist | Add incremental inbox sync/backfill, subscription renewal, missed-event repair, reconciliation, reply approval and operator handoff without duplicate messages. |
| W01 | Standalone automation API/engine exists; composer wiring incomplete | Finish composer rule creation and publish-target binding before adding more templates. |
| W02 | Instagram-oriented triggers/send-DM steps | Add documented comment/private-reply and public-reply automations per eligible provider; explicitly distinguish webhook events from polling and enforce native-window restrictions. |
| W03 | Condition/send-DM graph only | Add general triggers, branches, delays, actions, webhooks, schedules, versioning, validation, test runs and cancellation. Reuse durable jobs and safe external-operation semantics. |
| W04 | No general outbound campaign system found | Add sequences/broadcasts/cross-channel workflows, list membership, suppression, unsubscribe/consent and budget limits; avoid conflating marketing outreach with transactional replies. |
| W05 | Runs/repair primitives exist | Extend run/event history, version restore, templates, enrollment, takeover, dry-run/backtest, retries, failures, idempotency, repair/backfill, audit and human approval for each newly supported action. |

Evidence: [analytics provider](../../apps/api/src/live-insights.ts#L113), [analytics service](../../packages/services/src/analytics.ts#L283), [automation API](../../packages/contracts/src/automations.ts#L114), [automation schema](../../packages/core/src/domain/automation.ts#L167), [communication outcomes](../../packages/communication-providers/README.md#L15), [DM dispatch](../../packages/services/src/dm-dispatch.ts#L87).

### Business-agent management

The existing agent workspaces, channels, rituals, approvals, memories and file/runtime services are a partial foundation. They are not proof that every account-level business-agent management operation exists. Reuse and map these features before creating new agent infrastructure. [Agent contract](../../packages/contracts/src/agent-workspace.ts#L204), [channel contract](../../packages/contracts/src/agent-channels.ts#L14), [runtime configuration](../../apps/api/wrangler.toml#L94).

| ID | Required assessment / work | Acceptance boundary |
| --- | --- | --- |
| G01 | Map current agent onboarding/settings/usage to account-level business-agent controls, budgets, allowed senders and human handoff. | Tenant/account ownership and permitted actions survive channel changes and revoked credentials. |
| G02 | Map/add structured business information, FAQ CRUD, website/file knowledge ingestion and deletion, reusable skills and UI skills. | Versioned authorized knowledge is inspectable; source content cannot grant itself permissions. |
| G03 | Map/add connector/tool discovery, tool schemas, credentials, refresh, manual runs and per-operation logs. | Existing tool/approval boundaries remain authoritative; no arbitrary connector can inherit unrelated grants. |
| G04 | Add repeatable test messages, event state, evaluation cases/runs/summaries and regression gates for changed skills/knowledge. | Evaluations measure observable outcomes, use bounded fixtures and do not send real messages or spend money by default. |

### Ads, conversions and measurement

No customer-facing ads/conversion domain was found in the registered public API. Internal product analytics does not implement this workstream. [Evidence](../../packages/contracts/src/index.ts#L49), [product telemetry](../../packages/services/src/product-analytics.ts#L72).

| ID | Work needed | Acceptance boundary |
| --- | --- | --- |
| B01 | Ad-account connection, discovery, ownership and permission checks for Meta, Google, TikTok, LinkedIn, X, Pinterest, Reddit, Microsoft, Amazon, Snapchat and The Trade Desk; evaluate additional advertised networks with independently unverified provider access and beta networks individually. | Account eligibility and read/write scope are known; no social token is assumed to grant advertising access. |
| B02 | Campaign/ad-group/ad-set/ad/creative CRUD, budgets, bidding, status, placements, targeting, media upload and provider-specific validation. | Read-only first; approved bounded writes then reconciliation and audit. |
| B03 | Boost an existing eligible organic post and connect it to paid campaign outcomes. | Correct post/account identity, explicit spend approval, provider eligibility and stop controls. |
| B04 | Spend, impressions, reach, conversions and reporting by account/campaign/ad/time; breakdowns, attribution windows and exports. | Report freshness/units/currency and unsupported metrics explicitly; reconcile costs. |
| B05 | Audience management, saved targeting, lead forms, lead retrieval, pixels/tags and supported account administration. | Sensitive audience/lead data is permissioned; provider-specific capabilities remain distinct. |
| B06 | Automated ad rules, schedules, experiments, custom campaign-result ingestion and formulas. | Dry runs and bounded budgets precede automation; failed conditions stop spending. |
| B07 | Canonical customer conversion events, identity normalization, hashing where required, deduplication, delivery logs, retries and test events. | Same event is forwarded once logically; provider acknowledgements and failures are auditable. |
| B08 | Conversion adapters for supported advertising networks plus Klaviyo, Attentive, Mailchimp, Impact, Awin, Taboola, Outbrain, Criteo, Spotify Ads, Quora Ads, Nextdoor Ads, AdRoll, Campaign Manager 360, Whop and custom endpoints. | Destination-specific schema, consent handling and partial-failure reporting; availability verified separately. Include conversion actions/goals/custom goals/custom conversions, campaign bindings and adjustments where supported. |
| B09 | Consent-aware first-party/server-side tracking, custom domains, pixels/tags, attribution identity and installation on supported commerce/CMS sites; tracking-link/redirect/postback-token management and stats; forwarding rules; conversion audits/monitors and delivery diagnostics. | No tracking before the configured consent boundary; bounded collection and removal are testable. |
| B10 | Connected Google Analytics, Search Console and Tag Manager operations, reports, realtime, metadata, sitemaps and supported URL inspection/publishing workflows. | Delegated grants and site/property permissions are enforced; internal analytics remains separate. |

Additional ads scope, **B11**: managed advertiser onboarding/verification/documents, multiple advertiser businesses, managed account opening/capabilities, statements, balances and monthly spend caps. This requires a separate commercial/provider decision. Account types explicitly unavailable in the access register remain blocked. Ads media/catalog feeds/batches, account permissions, staged changes/confirm/restage, preview/review alerts, experiments and custom result formulas also need operation-level mapping within B01–B06.

### Office, CRM, content and commerce

Existing lifecycle email, a retention-booking webhook, public Drive URL import and product billing are useful but do not constitute the customer integrations below. [Contract inventory](../../packages/contracts/src/index.ts#L49), [transactional email](../../apps/api/src/messaging-providers.ts), [booking webhook](../../apps/api/src/webhook-routes.ts#L112), [public media import](../../packages/services/src/media.ts#L113).

| ID | Work needed | Provider / behavior inventory |
| --- | --- | --- |
| O01 | Delegated mailbox connections and email API | Gmail, Microsoft mail and IMAP/SMTP: messages/threads, search, draft/send/reply/reply-all/forward, scheduled sends/cancellation, signatures/send-as/shared mailboxes, attachments, folders/labels, read/archive/trash, version conflicts, open/click/reply/bounce events, sync tokens, subscription renewal and safe send replay. Enforce personal-mail anti-abuse limits; bulk marketing is separate. |
| O02 | External calendar API | Google/Microsoft calendars: calendar discovery, events, attendees, updates/cancellation, recurrence/instance handling, RSVP, free-busy/available slots, meeting links, incremental sync and explicit stale/partial-result handling. Publishing calendar remains a separate feature. |
| O03 | External cloud-file API | Drive/OneDrive: list/search/read/upload/update/export/share/delete, folder creation, public sharing and Google Picker sessions. Google Drive access is limited to app-created/user-picked files in the documented scope; do not assume blanket access or team/shared-drive administration. Add change notifications only where supported. Existing R2 files remain the storage layer. |
| O04 | Address-book sync | Google/Microsoft provider contacts: supported read/search with permission and pagination semantics, integrated with the customer contact model. Full provider contact mutation is a separate scope decision, not assumed from read support. |
| O05 | CRM integrations | HubSpot, Salesforce and LeadConnector: only actually exposed resource operations, contact and conversation sync, activities and available conversion/ad/workflow links. Verify each provider's advertised scope before assuming full object CRUD. |
| O06 | Blog/content connectors | WordPress, Shopify blogs, Wix and Webflow: sites/collections/authors/tags/categories, article creation/editing/publishing, featured media and drafts/native schedules where supported. |
| O07 | Commerce and catalogs | Shopify and eligible self-hosted WordPress/WooCommerce stores: products/variants/prices/options/images, collection membership/order, inventory/locations/channels, metafields/metaobjects, markets/price lists, pages/menus/redirects, discounts/codes, marketing activities, catalogs, orders/edit/cancel/refund validation, customers and draft orders/invoices. Discover capabilities per store; WordPress.com is not assumed to provide this commerce access. Product subscription billing stays separate. |
| O08 | Customer payment-event connectors | Stripe, Paddle and Chargebee: connect customer accounts and normalize authorized sales/subscription events for reporting and conversions. These are separate grants from the product's own payment provider. |

### Communications, telephony and creator operations

Voice-note handling and transcription are present building blocks, not proof of a phone or SMS service. No public number/call/SMS/verification/payout domain was found in the typed API. [Contract inventory](../../packages/contracts/src/index.ts#L49), [agent channel contracts](../../packages/contracts/src/agent-channels.ts#L14).

| ID | Work needed | Prerequisites / completion |
| --- | --- | --- |
| C01 | Complete customer WhatsApp onboarding, templates, media, interactive messages/flows and messaging receipts. | Business permissions, account/number ownership, consent and native-window policy; support replay-safe sends. |
| C02 | Add LINE, WeChat and iMessage customer message adapters. | Provider eligibility and reliable identity/session bridge first; document provider-specific delivery, edit, attachment and availability limits. |
| C03 | Number search/purchase/assignment/porting/release and ownership/regulatory metadata. | Commercial carrier/provider agreement, available regions, tenant billing and operational ownership verified. |
| C04 | SMS/MMS and RCS send/receive, attachments, receipts, agent registration and unsubscribe/consent. | Country/sender registration and provider capabilities; atomically reserve costs and reconcile segments/delivery. |
| C05 | Voice call lifecycle, call control, recordings/transcripts, realtime media/SIP/WebRTC and supported AI-agent handoff. | Separate realtime architecture and provider access; explicit recording/consent requirements, budgets and failure/call termination behavior. |
| C06 | Verification-code send/check, abuse controls, spending caps and channel fallback. | Proven provider delivery and caller authorization; retries cannot create unlimited attempts or charges. |
| C07 | Shared contacts, support/broadcast operations and per-channel usage/read/delivered/failed status. | I01/I05/F09 plus channel-specific limits, suppression and delivery reconciliation. |
| C08 | Branded calling and sender identity management, business verification/hosted links, approved numbers and call reasons. | Separate identity/provider review and number ownership; display status and remediation without claiming approval before confirmation. |
| C09 | Platform administration beyond send: WhatsApp sandbox/templates/library/Flows/assets/versions/responses, account profile/blocking/catalog/groups/calling settings; iMessage sender ordering/registration/cancellation, reservation, opt-in and groups; RCS brand/agent launch, capability checks and test devices. | Distinguish staged registration/test capabilities from approved live sending; reuse customer credential/audit/budget controls. |
| K01 | Creator campaign onboarding, budgets/economics, invitation/open enrollment, participant approval/suspension/removal/settlement, creator accounts/portal, draft revisions/submission review, product samples/shipping/referral codes and performance/authenticity tracking. | Confirm exact public workflow scope; reuse reviews/contacts/analytics rather than building disconnected copies. |
| K02 | Creator payee onboarding, payables, batch payout preview/create/confirm/cancel, balances/transactions, top-up preview/confirm/cancel/invoices/receipts, auto-recharge, statements and external-settlement/record-only modes where supported. | Payment partner access, required identity checks, financial controls and explicit approvals; do not infer that product checkout enables marketplace payouts. |
| K03 | Support-assistant/feedback request/status and documented support workflows. | Define whether API support automation is a product requirement; redact customer data and keep diagnoses grounded in recorded operation state. |

### Enterprise, security and commercial operations

| ID | Current state / proposed completion |
| --- | --- |
| E01 | Existing roles, API keys and identity-provider organizations: verify available SAML/OIDC SSO/MFA features and actual deployment before commissioning replacements. Add only missing tenant administration, policies and documented entrypoints. |
| E02 | Assess/add SCIM provisioning/deprovisioning, service credentials, scoped key rotation, IP restrictions and custom-role requirements. Membership removal must revoke effective access across tokens and channels. |
| E03 | Define retention/deletion/export for media, messages, mailbox data, contacts, audit trails and backups; connect provider revocation/deletion callbacks to local cleanup. Separate content retention settings from retained billing/security metadata. A zero-content-retention mode must explicitly define content-once webhook delivery, deletion timing, upload lifetime, replay/retry limitations and any required abuse-control exceptions; it is not synonymous with deleting all identifiers. |
| E04 | Add audit export, security/incident runbooks, recovery/restore drills, operational status and enterprise documentation backed by actual controls. Certification/compliance statements require evidence and an appropriate external assessment. |
| E05 | Extend product meters, prepaid/credit controls, invoice/usage visibility, alerts, spending reservations and refunds/reconciliation for costly operations. Feature coverage does not require matching another product's exact price points. |
| E06 | Complete public documentation, quickstarts, examples, API explorer, change log, skills and compatibility tests. Additional Node/TypeScript, Python, Go, Ruby, Java, PHP, .NET and Rust SDK coverage should be generated only after public schemas and error/retry contracts stabilize. Add supported external workflow-builder/distribution adapters and a read-only documentation discovery surface separately from mutating tools. |

Evidence: [workspace administration](../../packages/contracts/src/workspace.ts#L462), [authorization policy](../../packages/services/src/authorization.ts#L41), [billing](../../packages/contracts/src/billing.ts#L103), [current API documentation](../../apps/docs/content/docs/api-reference/index.mdx), [local verification policy](../TESTING.md).

## Architecture and dependency decisions

1. Preserve the typed contract, domain services, shared client and workspace access gate as common seams. Extend provider metadata to distinguish operations, credentials, account types and availability. Do not force mailbox, ads or telephone operations into the social-post schema.
2. Extend existing encrypted credential storage and refresh coordination to independent provider grants. A social grant does not automatically authorize ads, email or CRM access.
3. Build external-operation status/reconciliation and customer event delivery on the current transaction witness and durable job infrastructure. Reuse current ambiguous-send handling. Do not promise exactly-once external execution for a provider that cannot deduplicate or reconcile.
4. Add a transactional event outbox, separately signed delivery attempts and versioned customer events. Best-effort product analytics is not an event-delivery mechanism.
5. Give costly writes separate scopes, budget reservations, optional approval and audit receipts. Start new domains read-only, then add bounded writes, sync/recovery and automation in that order.
6. Standardize operation metadata, error codes, pagination and discoverability once; derive surface coverage reports and test expectations from it. Preserve curated CLI workflows and small MCP discovery tools.
7. Keep the existing hybrid runtime boundary explicit: Cloudflare API/durable jobs, Postgres/storage and Node-compatible provider/media compute. Verify deployed topology before adding another queue/scheduler or assuming the publishing path is AWS-based.
8. Treat provider access, consent, account ownership and rollout evidence as first-class work dependencies. A connector icon, schema enum or test fixture cannot satisfy them.

## Delivery sequence

The named phases are capability/release boundaries, not calendar estimates or whole-phase implementation barriers. Use the [parallel agent delivery plan](parallel-agent-delivery.md): 29 initial end-to-end slices, minimal interface/start versus integration blockers, four active slots, isolated worktrees/resources, and independent requirement-level test evidence. White-labeling and publishing repairs start together; analytics, events, media and later provider reads proceed whenever their actual interfaces/access permit. Independent platform-access requests and research can proceed alongside foundation work. Size individual slices after prerequisites and one representative implementation are measured.

| Phase | Deliverable | Work packages / dependencies | Exit gate |
| --- | --- | --- | --- |
| 0 | Trustworthy inventory and existing-path repairs | F01/F10, R01–R14, WL01/WL04 design, WL10 acceptance design; provider-access register | Every offered feature has accurate availability and a tested request path; access blockers and live unknowns are visible. |
| 1 | Reliable developer platform | F02–F09/F11/F12, WL02/WL06/WL07 pilot, WL08 decision, early WL03/WL04 work and baseline E03 controls; retain existing auth/jobs/reviews | Concurrent replay, tenant isolation, credential refresh and customer webhook recovery pass; external SDK install and cross-surface discovery work. |
| 2 | Complete social publishing and scheduling | Platform table, P01, S01–S05, M01–M03; WL03/WL04/WL06/WL07/WL09 integrated pilot and WL05 approvals where promised | Supported formats/settings, queues, CSV, calendar/search and structured CLI/MCP authoring work end to end on approved networks. |
| 3 | Analytics and engagement | A01–A05, I01–I06, W01/W02 and E03 data controls | Metrics have verified semantics/freshness; comments, permitted DMs/reviews and event repair operate without duplicate sends. |
| 4 | General customer automation | W03–W05, G01–G04, contacts/consent and channel work | Versioned, inspectable workflows with delays/actions, human stops, suppression and budget limits. |
| 5 | Ads and measurement | B01–B11 plus F03/F05/F06/F09 | Read-only reporting first; approved bounded spend and traceable conversion delivery follow. |
| 6 | Office, CRM, content and commerce | O01–O08 plus delegated credentials/events/contacts and E03 data controls | Provider-specific read/write/sync behaviors pass with consent, deletion and tenant isolation. |
| 7 | Communications and telephony | C01–C09; carrier access, E03 data controls and paid-usage infrastructure | Number ownership, receipts, consent, abuse controls and cost reconciliation verified before general availability. |
| 8 | Creator and enterprise expansion | K01–K03/E01–E06; payment/security dependencies | Required financial approvals, support/audit/retention and enterprise administration are demonstrably operational. |

White-label self-service requires WL01–WL10 evidence for every promised surface and domain lifecycle. It need not wait for the ads, office or communications milestones. The independent white-label release gates are defined in [white-label delivery](white-label-delivery.md).

Data minimization, retention/deletion, access revocation and export policy must be settled before launching inboxes, mailboxes, CRM data or recorded calls; they do not wait for Phase 8. Enterprise-specific certifications and administrative packaging can follow later.

Phases 0–3 establish a coherent social product milestone. Phases 4–8 remain in the full inventory; selecting this initial milestone does not mark those capabilities complete or rule them out permanently.

## First implementation slices to specify

These are draft candidates, not published issues. Validate the behavior and approval dependencies before assigning owners or estimates.

| Slice | Complete user outcome | Blocked by |
| --- | --- | --- |
| 01 | A user chooses an Instagram Story, saves/loads it and publishes the intended Story; incompatible media is rejected. | Confirm provider access; R02/R03 |
| 02 | A Pinterest user connects, selects a board and publishes an image pin to that exact board through UI/API, with the returned provider URL. | Verified connection scope/UI exposure; R04 |
| 03 | A Bluesky user completes supported authentication and publishes a text/image post with refresh/reconnect behavior. | Credential-flow decision/access; R05 |
| 04 | An ordinary authorized user reads real Instagram analytics with explicit window/freshness and unavailable-metric states. | Analytics permissions and launch-flag decision; A01 |
| 05 | A customer subscribes to post completion and verifies a signed event; timeout/500 retries and replay are visible. | F03/F04 |
| 06 | A user invokes an already-implemented review or analytics operation through hosted MCP with the same permissions and structured result as REST. | F01/F08; use existing hosted OAuth |
| 07 | A user adds two posts concurrently to recurring slots across a DST boundary and sees unique intended publish instants. | S01 and F02 |
| 08 | A user imports a CSV with one invalid row, sees per-row outcomes and safely retries only failed rows. | Existing bulk-create behavior, F02 and S02 |
| 09 | A user reads/replies to one eligible Instagram comment from the customer inbox; duplicate webhooks do not repeat replies. | I01/I02/F04, provider scopes |
| 10 | An authorized channel owner retrieves available YouTube captions/transcript through the public API and CLI/MCP, with clear ownership, cache and no-caption states. | M02, YouTube grants and F08; keep generic Instagram-link transcription as a separate local capability |

Later slices expand one provider or operation at a time through the same seams. Ad spending, phone-number purchase, bulk outreach and payouts require separate deliberate approval paths and are not automated smoke tests.

## Provider-access register to create before estimating

For every provider/product, record application owner, permitted use case, environments, approved scopes, account types, review/audit status, required commercial agreement, quotas, cost unit, callback/webhook URLs, test account, renewal requirements, access limitations and the person responsible for resolving blockers. Store secret references rather than credential values.

Concrete primary-source dependencies:

- Meta business access verification and permission App Review are separate gates for relevant cross-business operations: [Tech Providers](https://developers.facebook.com/docs/development/release/tech-providers).
- TikTok direct posting has audited-client and creator/UX requirements; unaudited clients have private-viewing and user restrictions: [Content Sharing Guidelines](https://developers.tiktok.com/doc/content-sharing-guidelines).
- LinkedIn community management has vetted access and development/standard tiers: [Community Management overview](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/community-management-overview).
- Certain Google mailbox/user-data scopes require verification and potentially a security assessment; determine the exact requested scopes and applicable exceptions: [Restricted-scope verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification).
- Messaging, advertising, telecom and payout access need their own provider eligibility assessment. Their approval state cannot be inferred from social publishing credentials or product checkout access.

## Definition of done for each capability

- The behavior is listed in the platform/account-type/surface matrix with current limitations and provider access evidence.
- An authorized user can complete the intended workflow; denied scope, wrong workspace, removed membership, expired grant, unpaid/budget-limited state and unsupported provider behavior fail correctly.
- Settings survive every relevant serialization boundary and media/provider constraints are checked before irreversible work.
- Duplicate/concurrent requests, restarts, delayed or duplicated webhooks, token refresh, provider 429/Retry-After, accepted-but-response-lost, cancellation and partial success have defined outcomes and regression tests.
- Billing and quota outcomes reconcile with actual provider outcomes; ambiguous external delivery is not assumed to have failed or succeeded.
- UI, REST, SDK, CLI, MCP, events and documentation expose the intended coverage. A deliberately unsupported surface is clearly labeled.
- Local verification follows [TESTING.md](../TESTING.md): affected tests/types, boundary checks and non-mutating lint; disposable database integration for backend changes; browser/performance checks for applicable UI/cache changes.
- Real OAuth/publishing/messaging/spend verification stays opt-in. Deployment readiness, canary evidence, alerts and rollback are recorded separately from passing local fixtures.

## Immediate decisions

1. Confirm the initial customer and release scope, with social core as the recommended first boundary and the full business-platform inventory retained.
2. Choose which incomplete existing platforms to finish versus keep gated; establish provider access status before promising dates.
3. Decide the customer/profile/workspace hierarchy and required public surfaces for each workflow.
4. Agree on the operation/event/idempotency contract and metering boundaries before expanding connectors.
5. Create the access register, capability matrix and small brand/authority/host contracts. Schedule ready end-to-end slices from the [parallel plan](parallel-agent-delivery.md), including the isolation/test-enabling work; track independent verification against exact revisions.
6. Confirm the initial white-label promise: central-host branding, custom domains, branded mail, supported consent identity and any optional reseller billing. Keep incomplete surfaces visible in the launch gate.

No external tracker issues, labels, branches, deployments or provider mutations were created by this research.
