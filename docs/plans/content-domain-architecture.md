# Content domain and internal API architecture

Status: draft for product and architecture review, 2026-12-07. This records proposals and open decisions, not an approved schema, implemented behavior, or a delivery estimate. No application code changes are part of this document.

## Purpose and sequencing

Design the content structures and internal service/API contracts before expanding materially different publishing domains. Existing social publishing, long-form documents, channel messages and future advertising need distinct data and lifecycles. Confirmed first-release priority (Q10): full hosted-dashboard white-labeling plus complete publishing for the selected providers, including connection/reconnection, supported formats/settings, scheduling and failure recovery. Analytics and inbox expansion are separate subsequent delivery scope. Public API/SDK expansion follows; the dashboard's internal contracts must be sound first. Preserve existing analytics/inbox behavior during these changes.

This supplements the [capability roadmap](platform-capability-roadmap.md), [white-label plan](white-label-delivery.md) and [parallel delivery plan](parallel-agent-delivery.md). Their earlier slice ordering is provisional: new content kinds must consume the reviewed contracts below. Existing isolated repairs and brand work can continue where they do not change those contracts. Do not implement every future domain before shipping current improvements.

## Current model and constraints

| Inspected structure | What to preserve | Design pressure |
| --- | --- | --- |
| [Post](../../packages/core/src/domain/post.ts), [groups and segments](../../packages/core/src/domain/post-group.ts) | Workspace ownership, one default group, ordered segments and selected per-target groups. | A segment contains text, media references and optional delay. This is a social content structure, not a general article or advertising structure. |
| [Post target](../../packages/core/src/domain/post-target.ts) | Typed platform settings, scheduling, attempts and persisted provider continuation state. | One target combines publication intent, execution state and a single remote ID/URL. Threads and other multi-resource operations need more precise receipts. |
| [Write contract](../../packages/contracts/src/workspace.ts), [client mapping](../../packages/client/src/post-write.ts) | One typed path for dashboard and other consumers; connection-specific variants. | Separate wire/domain/provider representations need explicit mappings and preservation tests. Adding fields independently at each layer invites silent loss. |
| [Legacy provider content](../../packages/core/src/publishing/post.ts), [publish executor](../../packages/worker/publish-target.ts) | Existing adapters and durable execution behavior. | Provider payloads use another content/settings representation. Consolidate authoritative domain validation and keep transport mapping explicit; do not add a third independently maintained universal schema. |
| [Post writes](../../packages/services/src/posts.ts), [reviews](../../packages/services/src/reviews.ts) | Workspace checks, graph validation, review integrity and external submission identity. | Revision, approval, target-setting changes and queued work must have defined concurrency semantics. |
| [Media](../../packages/core/src/domain/media.ts) | Workspace-bound stored assets and their processing lifecycle. | Reuse assets across domains while keeping contextual alt text, cropping, placement and rendering in the referencing content. |
| [Provider capabilities](../../packages/connections/src/types.ts) | Existing connection, token lifecycle and provider validation seams. | Global booleans cannot describe every operation, content kind, destination, grant and account eligibility combination. |

These are source observations, not claims about deployed behavior or demonstrated defects in every path.

### Concrete issues the design must resolve

- Asset references differ: core `MediaRef` omits thumbnail selection fields present in the write contract and executor. Define one authoritative reference model with contextual presentation fields.
- Provider content supports title/tags, while stored segments do not; the [executor mapping](../../packages/worker/publish-target.ts#L277) supplies empty tags and no title. Segment delay also needs an explicit save/hydrate/execute contract before it is promised.
- A full [post update](../../packages/services/src/posts.ts#L419) cancels old target jobs, deletes target rows and creates new target identities. The new design must preserve existing remote outcomes, attempt history and continuation state when authored content changes.
- [Review approval](../../packages/services/src/reviews.ts#L320) fingerprints content before its mutation transaction; destination/options are outside that content fingerprint. Specify and atomically enforce exactly what is approved during concurrent edits and worker claims.
- [Media reclamation](../../apps/api/src/execute-job.ts#L65) currently checks social-post content using a text match. Additional content families require exact shared reference/retention accounting before shared assets are safe to reclaim.
- Preserve [committed execution receipts](../../packages/services/src/jobs.ts#L27), worker attempt fencing, confirmed-outcome recovery and explicit uncertain-outcome handling. These are existing reliability mechanisms to extend, not replace with a generic retry loop.

These source-level findings need focused regression cases during implementation; no concurrent exploit, live publishing failure or production data loss was exercised in this audit.

## Proposed domain boundaries

| Domain | Owns | Shared dependencies |
| --- | --- | --- |
| Social publishing | Social drafts, ordered threads, photo/video/carousel formats, per-network variants, publication plans and outcomes. | Assets, workspace access, destination eligibility, revisions, durable execution. |
| Long-form publishing | Article documents, title, summary, rich body, references to taxonomy/author, document revisions and remote article updates. | Assets, workspace access, destination eligibility, revisions, durable execution. |
| Channel messaging | Authored channel messages and their sends/edits where supported. Customer inbox conversations remain a distinct domain. | Assets, workspace access, delivery identity and eligible channel destinations. |
| Advertising | Campaign objectives, budgets, delivery groups, audiences, creatives, ads, provider status and performance. | Workspace access, provider grants, assets, audit and durable execution. |
| Shared platform | Agency brand context, workspace membership, credential grants, asset storage, execution receipts and audit/event envelopes. | Existing shared services; branding never grants data access. |

An editorial collection of related work and an advertising campaign are different concepts. Avoid an ambiguous generic `campaign` table spanning both. A future editorial grouping feature can link independently editable social drafts, articles and creative assets without owning advertising budgets.

Keep these boundaries within the existing modular application initially. A domain boundary does not require a separate service, database, queue or cloud runtime. Choose infrastructure from execution requirements, not from a new content-type name.

## Proposed content structures

Shared fields are identity, workspace, kind, schema version, author, timestamps and revision identity. Content payloads are validated discriminated structures. Each kind defines its legal fields and invariants; arbitrary metadata is not a substitute for a content contract.

| Kind | Representative authored data | Target-specific data |
| --- | --- | --- |
| Social post/thread | Ordered stable segment IDs; text; ordered asset references; contextual alt text; optional inter-segment delay. | A selected content variant; eligible social format; reply/quote relationships; typed provider options. |
| Article | Title, summary and a versioned document body with typed blocks or nodes; embedded asset references. | Destination-bound author/taxonomy IDs, slug, remote publication state and supported provider extensions. |
| Channel message | Body with an explicit formatting dialect, ordered attachments and optional reply reference. | Channel destination and operation-specific options. |
| Ad creative | Authored text/headlines, assets and destination references, with provider-specific creative structures where required. | Placement/format compatibility and links to advertising resources. This does not contain the campaign's budget or lifecycle. |

The article document format and supported import/export formats remain an architecture decision to validate with the editor and renderer. Define deterministic rendering and sanitization. Do not treat social plain text, Markdown, arbitrary HTML and an editor document as interchangeable strings.

Confirmed product behavior (Q11): one idea can produce an X thread and a WordPress article as related, independently editable content, with optional explicit derivation/reuse. Existing default/per-network social variants remain supported. An edit to an article must not silently change approved social content or an active advertising creative. Automatic generation is a separate feature; automatic synchronized cross-kind edits are outside this agreed behavior. See the [content glossary](../../GLOSSARY.md).

## Proposed persistence and relationships

Names below describe responsibilities; final table and endpoint names require contract review.

```mermaid
erDiagram
    WORKSPACE ||--o{ CONTENT_ITEM : owns
    CONTENT_ITEM ||--o{ CONTENT_REVISION : versions
    CONTENT_REVISION ||--o{ ASSET_USAGE : references
    ASSET ||--o{ ASSET_USAGE : reused_by
    CONTENT_REVISION ||--o{ PUBLICATION_PLAN : selected_by
    DESTINATION ||--o{ PUBLICATION_PLAN : receives
    PUBLICATION_PLAN ||--o{ OPERATION : executes
    OPERATION ||--o{ REMOTE_ARTIFACT : records
    WORKSPACE ||--o{ AD_CAMPAIGN : owns
    AD_CAMPAIGN ||--o{ AD_DELIVERY_GROUP : contains
    AD_DELIVERY_GROUP ||--o{ AD : contains
    AD_CREATIVE ||--o{ AD : used_by
```

The advertising branch is an illustrative domain boundary, not a universal provider hierarchy. Some providers have different nesting, shared budgets or reusable creatives. Preserve those relationships in typed provider-specific models rather than manufacturing identical semantics. All workspace-owned advertising resources and creatives must carry and enforce workspace ownership even when omitted from the compact diagram.

- **Content item:** stable authored identity and current editable revision. Related variants can share a content family without sharing mutable payloads by accident.
- **Content revision:** immutable validated payload with `kind` and `schemaVersion`. Optimistic concurrency protects edits; immutable revision identity protects execution and approval. Stable segment IDs support ordered remote receipts.
- **Asset usage:** contextual reference to an owned asset and, where necessary, a stable processed rendition. Asset deletion/retention must account for queued references and approved revisions.
- **Destination:** publishable page, profile, board, blog, channel or ad account. A credential grant can authorize multiple destinations; authorization and eligible destinations are rechecked server-side. Preserve existing connection identities during incremental migration.
- **Publication plan:** selected content revision/variant, destination, typed operation options, intended schedule and approval binding. An article remote update and a new social publication are distinct commands.
- **Operation:** one logical external mutation, with attempts, idempotency scope, continuation state, fencing, cancellation policy and observable outcome.
- **Remote artifact:** provider-assigned identity and relationship, including one receipt per thread segment when applicable. Record enough durable progress to resume safely; one URL on an aggregate cannot represent every external effect.

Proposed storage is relational identity/ownership/relationships and indexed query fields, with versioned, validated kind-specific JSON payloads for authored document structures. Avoid an all-optional universal row and an unvalidated JSON-only database. Promote fields to indexed columns when actual calendar/search/filter queries require them. Schema version and edit revision have different purposes.

Every reference must be checked for workspace consistency. Composite constraints should enforce that where practical, with service-level checks for polymorphic or external references. Branding is trusted request/operation context, not a replacement workspace key. Queued operations record the needed brand policy and never depend on an ambient browser hostname.

## Separate lifecycles

| Concern | Example states and rules to specify |
| --- | --- |
| Authored content | Editable draft, archived; revision history. Saving content does not imply a remote operation. |
| Review | Pending, approved, rejected or invalidated. Approval binds the selected content revision and consequential destination/options; define which edits require renewed approval. |
| Publication plan | Draft, awaiting approval, scheduled, executing, completed, partially completed, failed or cancelled as applicable. Aggregate status is derived from concrete outcomes. |
| External operation | Queued, running, waiting on provider, succeeded, confirmed failed, outcome unknown or cancelled where actually possible. Preserve a distinction between known failure and a lost response after a possible external success. |
| Remote resource | Provider-specific existence, processing, publication, moderation and deletion state. Local operation success and remote visibility are not identical. |
| Advertising | Desired configuration, provider effective status, moderation and delivery/spend observations. Pausing a campaign and deleting a post do not share one generic transition. |

Specify transitions, actor permissions and recovery paths rather than adopting every example state everywhere. Durable progress and remote IDs survive retries. An unknown outcome triggers provider-supported reconciliation or an explicit unresolved state; it must not automatically repeat an unsafe creation. Cancellation cannot promise reversal of an already committed provider effect.

### Confirmed edit policies

- **Q12 — Approved/scheduled content:** editing creates a new draft revision. The selected approved/scheduled revision remains unchanged until an authorized user explicitly replaces it. Replacement requires renewed approval wherever review is required. Specify atomic replacement versus an already-claimed execution; an edit must not imply cancellation of an external effect.
- **Q13 — Published content:** saving an edit leaves the remote publication unchanged. An explicit update command selects the new revision for destinations that actually support updates. Report each destination's result independently, including unsupported, confirmed failure and unknown outcomes. Never silently recreate a remote publication as an update fallback.
- **Cross-policy invariant:** a saved draft, an approved revision, a scheduled execution and a published remote resource can refer to different revisions. Show their relationship clearly rather than replacing them with one ambiguous latest-content status.

For advertising, define money as exact amounts with currency and explicit budget period; distinguish desired budget from observed spend. Do not model budgets as unconstrained floating-point numbers. Spend-changing commands need explicit advertising permissions, audit and replay semantics when that domain is implemented.

## Internal API and adapter contracts

The dashboard must consume the same authoritative services and schemas as other clients. Keep the current workspace-scoped API convention. The following resource groups are illustrative, not frozen paths:

| Resource/command | Contract responsibility |
| --- | --- |
| Social drafts and revisions | Create/save/retrieve ordered content and variants; expected revision on mutation. |
| Articles and revisions | Save a typed document with article validation, without social-only required fields. |
| Destinations and eligibility | Describe operations/content kinds/formats actually available for this workspace, grant and destination, with unavailable reasons. |
| Publication validation | Return field-specific issues and explicit transformations/unsupported fields before scheduling. Revalidate at execution when provider eligibility changes. |
| Publication plans and operations | Select an immutable revision/destination/options, schedule or start, read progress and request supported cancellation/reconciliation. |
| Remote resources | Return individual remote identities and supported update/delete commands. No implication that every provider supports all operations. |
| Advertising campaigns, groups, ads and creatives | Separate domain commands and authorization. Reserve the boundary now; implement provider-specific semantics later. |
| Calendar/search views | Read projections across eligible domains with kind filters, stable pagination and source identities. A common read view does not require a common write model. |

For each command, freeze input/output examples, schema, role/scope checks, expected revision, error codes, idempotency scope, synchronous versus asynchronous result, event identity and retry behavior. A reused idempotency key with different content must have a defined conflict result. Preserve existing consumers through explicit compatibility mappings; do not silently change current `/v1` post semantics.

Share the canonical content definitions between domain validation and contracts; use explicit transport codecs and provider adapters. Existing Effect domain/contracts and legacy Zod provider schemas require a consolidation plan and mapping tests, not a second manual source of truth for every new field. Provider options must be typed by provider **and operation**, with refinements against content kind/destination. Do not allow an article option on an unrelated social operation just because both use the same provider registration.

Adapter contract tests must establish both successful mapping and explicit rejection of unsupported data. No silent dropping of article titles, taxonomies, media order, alt text, social options or creative fields. Any lossy transformation must be deliberately specified and surfaced before execution. Capabilities describe actual eligibility, not just the presence of an adapter class.

## Migration proposal

1. Record existing post/group/target/review/job invariants and representative saved fixtures. Inventory every consumer, including composer, API, CLI/MCP, imports, automations and shares.
2. Freeze the minimal social revision/publication contract and the article contract using realistic examples. Define legacy-to-new mapping, including default groups, target group IDs, schedules, media metadata and provider continuation state.
3. Add schemas and migrations compatibly. Prove one complete existing social journey behind the new boundary before changing all adapters. Keep the old external contract working through an explicit mapping.
4. Add the first long-form destination against its own content model and reviewed shared publication seam. This is the second proof that the boundary works.
5. Backfill in bounded, restartable batches with stable identities and reconciliation reports. An explicit per-resource authority/cutover policy prevents two independent writers. A projection written transactionally or through an outbox must not become an uncoordinated dual-write scheme.
6. Exercise old queued jobs, in-flight provider continuation, pending reviews, public shares, retries and mixed-version deployments before switching the authoritative read/write path. Define rollback while old fields remain available; rollback must not replay completed remote effects.
7. Remove old representations only after consumer migration and measured reconciliation. Introduce additional content kinds through the proven contract; implement advertising separately when its product scope is selected.

Do not promise a full content migration, full white-labeling and every provider within one or two weeks before this inventory and the selected release scope are estimated. Architecture design should reduce future rework while preserving incremental delivery.

## Parallel work and review gates

| ID | Deliverable | Dependency and verification |
| --- | --- | --- |
| D01 | Current graph, consumers and preservation fixtures. | Read-only audit starts immediately. Record actual field mappings and existing tests. |
| D02 | Draft domain vocabulary, relationships and authored examples. | Review social variants, article documents and future advertising boundaries together. Record settled vocabulary in a glossary; unresolved choices stay in this draft. |
| D03 | Minimal social/article contracts and operation lifecycle. | Consume D01/D02. Include errors, tenancy, revision/review rules, replay and wire examples. Independent adversarial contract review before dependent implementations. |
| D04 | Additive storage, compatibility and migration design. | Can start from draft D03; finalize with reviewed contracts. Include query/index plan, backfill, authority, mixed-version behavior and rollback. |
| D05 | Existing social vertical slice. | Start implementation only after shared understanding and minimal contracts are confirmed. Preserve old consumers and independently verify on exact revisions. |
| D06 | First long-form vertical slice. | Develop alongside D05 against accepted shared interfaces, in separate owned files. Integrated acceptance uses the real shared service. |
| D07 | Advertising boundary/examples and future capability requirements. | Design only initially. Does not block social/article delivery after the shared boundary is reviewed. No premature advertising tables or provider adapter implementation. |
| D08 | Migration, isolation, race and end-to-end acceptance evidence. | Verifier drafts scenarios alongside D01–D04, then exercises D05/D06 and cutover. Tests do not wait until all feature work finishes. |

With four active slots, use coordinator/contract owner, current-model auditor, article/advertising model designer and independent reviewer during design. During implementation use the existing two-feature-owner plus verifier pipeline. Shared schemas, exports, migration allocation and composer ownership retain the file-lease rules in the parallel plan. White-label work can proceed independently once workspace/brand context is accepted. Public SDK distribution is later scope, not a prerequisite for these internal contracts.

Acceptance must demonstrate:

- A default social draft with per-network variants retains order, media metadata and settings across save, reload, schedule and execution.
- A multi-segment thread records each remote receipt and handles failure after an earlier segment succeeded without duplicating it.
- An article preserves its structured body, title and destination-bound settings without requiring fake social segments.
- Editing a draft after scheduling or approval cannot silently replace the selected approved content; concurrent stale edits conflict according to the reviewed policy.
- Explicit replacement of an approved/scheduled revision requires the applicable approval and handles a simultaneous worker claim without overwriting an already-committed outcome.
- Saving a post-publication edit makes no remote mutation; explicit updates run only for selected eligible destinations and expose partial results without creating duplicate publications.
- Connection revocation, destination permission changes and cross-workspace asset/destination IDs are rejected at the appropriate boundary.
- Provider acceptance followed by response loss has an observable unresolved/reconciled outcome and does not cause an automatic unsafe duplicate.
- Old queued work, pending review/share links and partial remote progress remain correct through backfill/cutover and rollback.
- Two brands can operate separate customer workspaces without content, assets, cache, links or queued notifications crossing boundaries.
- Advertising design examples represent provider-specific hierarchy, reusable creatives, exact money and desired/effective status without adding advertising-only fields to social content.

Use meaningful schema/mapper tests, real database migration and concurrency checks, provider-boundary fixtures and selected browser journeys. Keep fixture success separate from real provider approval/live acceptance. Follow [TESTING.md](../TESTING.md) and the repository verification skills when implementation begins.

## Agent-owned decisions and remaining work

Apply the roadmap's [decision authority](platform-capability-roadmap.md#decision-authority): research and adopt documented workflows without another user interview about equivalent behavior. Earlier accepted requirements remain authoritative. Q10 settles publishing-first sequencing; Q11–Q13 settle related-content independence and explicit replacement/update behavior; Q14 confirms the 17 launch destinations; Q15 confirms agency-paid access with external client invoicing; Q16–Q18 select the [agency access/onboarding behavior](agency-access-and-onboarding.md).

1. Complete provider format/operation requirements and review/offboarding policy from primary-source research. Record unsupported or uncertain operations rather than claiming availability. Escalate only a consequential product-specific divergence.
2. Determine provider-access prerequisites from available configuration and evidence. Discoverable facts are agent work; actual missing account approvals/credentials are recorded dependencies.
3. Choose article document representation, versioning and renderer/import boundaries after evaluating the current editor and a concrete long-form integration. Agents own this technical decision.
4. Freeze revision/approval/plan boundaries, remote receipt granularity and compatible target migration using D01 evidence and independent contract review.
5. Produce concrete schemas, command examples, migration steps, dependency slices and acceptance evidence requirements. Record enduring architecture decisions when justified; do not add a user confirmation gate for routine technical choices.
