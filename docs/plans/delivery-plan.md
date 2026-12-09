# Publishing and hosted branding delivery plan

Planning date: 2026-12-07. This is the implementation-plan entry point and priority order. Supporting documents contain detailed requirements; their earlier slice ordering does not override the confirmed scope here. Research and source audits are complete enough to begin the detailed architecture/contract work. Application implementation and launch verification are not claimed by this document.

Execution update: the [foundation implementation report](foundation-implementation.md) records implemented code, local verification and the remaining release work. Use that report for current completion status; this document defines the broader delivery sequence.

Dependency baseline: the [Effect stable upgrade](effect-stable-upgrade.md) is implemented and verified before further feature work; subsequent slices use the coordinated 4.2.1 packages and Node >=22.19.

## Release outcome

An agency can configure its hosted branded product, create customer contexts, invite scoped team/client roles, connect supported accounts, author the appropriate content, obtain approval when required, schedule/publish and recover from failures. Existing individuals keep their current experience and subscriptions.

Launch targets are the confirmed 17 destination families:

- Social: Instagram, Facebook, X, LinkedIn, TikTok, YouTube, Threads, Pinterest, Bluesky, Google Business Profile.
- Channels: Telegram, Discord, Slack.
- Articles/CMS: WordPress, Shopify, Wix, Webflow.

Full branding covers supported dashboard, custom domain, login/onboarding, invitations/mail, links/reviews, metadata/errors, domain lifecycle and applicable billing-return surfaces. Native provider consent retains the actual registered application identity where that is outside our control. Agencies pay the platform and invoice their clients externally.

Analytics/inbox expansion, public API/SDK expansion, advertising implementation, commerce and additional providers follow this release. Existing behavior in those areas must not regress. Internal API/schema design happens now. Advertising gets a domain boundary now, not premature production tables or adapter implementation.

## Decisions already made

Ordinary product behavior follows the verified research requirements. Agents research undocumented details and own engineering decisions; only a consequential product-specific difference needs user input. Keep all repository content, issues, branches, commits and PRs free of competitor references.

- Related social/article content is independently editable, with explicit reuse/derivation.
- Edits create a new draft revision; they do not silently replace approved/scheduled content. Explicit replacement renews required approval.
- Updating an existing remote publication is an explicit, capability-dependent command with per-destination results.
- Team membership and all/selected customer access are explicit. Roles are selectable, including sign-off-only Approver; a general invitation defaults to Member.
- Brand authority, customer access and financial authority are separate. An agency-covered customer is not required to buy a personal plan.

## Step 1: baseline, data model and contracts

Deliver reviewable entity relationships, versioned payload examples, lifecycle transitions, API commands/errors, tenancy/role rules, migration/cutover and an acceptance matrix. Independently review the contracts before dependent feature implementations; do not send technical choices back through another product interview.

### Architecture direction

| Boundary | Design direction |
| --- | --- |
| Agency/customer identity | Explicit agency/team and financial boundary above customer contexts; preserve current workspace data isolation. Separate brand from membership and billing. Map all/selected grants to the authoritative access service with revocation and provenance. |
| Social content | Preserve default/per-network variants and ordered thread segments. Introduce explicit immutable revision selection without losing media presentation fields or platform options. |
| Articles | Separate authored document/title/summary and destination-bound author/taxonomy/schema mappings. Version the document representation and render/import boundaries. Do not serialize an article as a fake social thread. |
| Channel messages | Typed formatting, attachments, channel/thread destinations and message-specific operations. Keep customer inbox conversations separate. |
| Publication | Separate authored content, selected revision/options/schedule, logical external operation, attempts and individual remote receipts. Preserve durable execution/transaction receipts. |
| Advertising | Separate campaign, delivery-group, ad and creative concepts, exact money, provider hierarchy and desired/effective state. Reuse owned assets and execution primitives without putting budgets on social posts. |
| Persistence/API | Relational ownership/relationships/query fields plus validated versioned content payloads. Canonical schemas, explicit transport/provider mappings, optimistic edit concurrency and workspace-scoped commands. |

Resolve current concrete gaps as part of this design: title/tags/thumbnail/delay representation differences, target replacement losing execution history, approval/edit/worker races, agency payer ownership repair and pooled financial exposure, and media reclamation limited to social-post content.

Baseline current tests and record failures separately. Make disposable database and browser resource isolation explicit before concurrent verification; local Docker access was previously blocked and must be resolved or this layer recorded as blocked. The fixture suite cannot replace a real database or real server/auth boundary.

Done when the minimal social/article/publication and agency/access contracts have examples, legal transitions, compatibility mappings, failure semantics and independent review. Unrelated brand UI work and isolated repairs need not wait for the whole architecture package.

Details: [content architecture](content-domain-architecture.md), [agency access](agency-access-and-onboarding.md).

## Step 2: prove the architecture with working journeys

Deliver two complete proofs against the accepted interfaces:

1. Existing social publishing, including default/custom variants, approval, scheduling, a multi-segment thread and failure/restart recovery.
2. WordPress article publishing, including connection variant, structured content mapping, draft/publish/update lifecycle and explicit remote outcomes.

Both require real persistence/service integration and browser/provider-boundary acceptance. Keep the current post contract compatible through explicit mapping. A successful interface mock is useful development evidence, not integrated completion.

In parallel, deliver default-brand plus agency brand settings/preview and begin verified domain/auth/mail integration on their accepted identity contracts. These proofs establish reusable patterns while other provider owners can work against frozen contracts; do not create a global barrier that all 17 providers must wait behind.

## Step 3: complete the provider and white-label queues

Each owner implements a complete bounded outcome across necessary data/API/UI/adapter layers and its tests. Use the [PV01–PV17 acceptance matrix](launch-provider-acceptance.md) to define exact formats, options, operations and access prerequisites.

- Repair and verify existing nine selected social families. Retain existing X Article/thread and TikTok photo-carousel paths; avoid duplicate replacement implementations.
- Add Google Business Profile and the three channel publishers using their correct destination/grant/message models.
- Complete WordPress and add Shopify, Wix and Webflow on article/CMS contracts, including collection mapping where required.
- Complete branding across domains/auth, queued mail, public/review/canonical links, entitlements and self-service administration/recovery.
- Complete the agency billing/access separation, scoped client roles and invitation/onboarding path. Preserve individual billing and prevent customer access to agency-wide finances.

Provider-specific app reviews, entitled accounts and domain/sender readiness are tracked from the beginning. A blocked live provider gate does not stop unrelated engineering, and an incomplete capability is not marked available.

Details: [provider acceptance](launch-provider-acceptance.md), [white-label delivery](white-label-delivery.md).

## Step 4: migrate and integrate continuously

Use additive schema changes, explicit compatibility adapters and restartable bounded backfills. Specify a single authoritative write path per migrated resource. Preserve IDs, reviews/shares, historical readable drafts, remote receipts and in-flight provider continuation. Verify mixed-version behavior and rollback before retiring fields.

Integrate independently checked slices as they finish. Verify the actual integrated candidate repeatedly; individual branches passing does not establish that the combined system works. Do not postpone all migration or integration testing until the last day.

## Four-slot parallel execution

| Slot | Ownership |
| --- | --- |
| Coordinator/contract owner | Shared schemas/API seams, migration allocation, ready queue, integration and evidence. Other agents review coordinator-authored changes. |
| Feature owner A | One complete ready publishing slice, then the next disjoint provider/repair slice. |
| Feature owner B | One complete ready branding/agency or article slice, rotating as dependencies clear. |
| Independent verifier | Acceptance scenarios from day one, then adversarial checks and exact-revision evidence for completed slices. |

Use separate worktrees and databases; lease shared files, migration IDs and browser port. A reviewed interface unblocks implementation before its whole upstream workstream finishes; real integration remains a release dependency. With two feature slots, run a rolling queue rather than pretending 17 owners can run simultaneously.

During the initial design interval, the feature slots can audit the current model and develop article/agency contracts while the verifier builds acceptance cases. Once contracts settle, switch them to the vertical implementation queue. Shared types and lockfiles have one accountable owner; avoid parallel conflicting definitions.

Details: [parallel execution and dependency rules](parallel-agent-delivery.md).

## Verification and release gates

Every slice needs applicable schema/mapping tests, database/service/worker checks and user-facing browser acceptance. Verify races, denied scopes, revoked membership, expired credentials, partial remote success, lost responses, retry/restart, revision approval and tenant isolation. A green unchanged suite is not evidence of a new feature.

The integrated candidate must demonstrate:

1. Existing individual journeys remain functional through migration.
2. Two unrelated agencies and their customers remain isolated across content, assets, credentials, financial responses, branding and async work.
3. Each promised provider/format completes connect/reconnect → author/reload → required review → schedule/publish → observable result and defined failure recovery.
4. Published edits and scheduled replacement obey the explicit revision policy; partial threads and uncertain creates are not duplicated.
5. Custom domains, real-server/auth boundaries, invitations, links and supported branded surfaces pass their own gates; fixture auth does not stand in for these.
6. Additive migration/backfill, mixed-version operation and rollback preserve customer data and already-confirmed external effects.
7. Build/type/static checks and applicable regression/performance checks pass, with failures/blocked layers reported honestly.

Follow [TESTING.md](../TESTING.md) and repository verification skills. Keep local fixtures, database integration, production-server/auth checks and authorized real-provider acceptance as separate evidence layers. Record exact revisions and distinguish passed, failed, blocked, stale and not-run. Live publishing, DNS changes and deployment are separate actions; planning is not a claim that they occurred.

## Timing and immediate next work

One to two weeks is the user's target. It is not yet a substantiated estimate for the full 17-provider and hosted-white-label release. First baseline the test environment, finish contract review, inventory actual provider/domain/sender access and size the resulting vertical slices. Then produce the dated ready queue and earliest evidence-backed release forecast. External app approval may outlast engineering work.

The next work is concrete contract/migration specification and a ready queue against those contracts—not more ordinary product questions. Initial order is baseline and schema/API review; social plus WordPress proofs alongside agency branding; rolling provider/white-label completion; continuous migration/integration acceptance. No broader analytics/inbox/SDK/advertising implementation enters ahead of this agreed release.
