# Foundation implementation

Status: implemented and verified locally on 2026-12-08, on `zuse/publishing-and-agency-foundations`. This report covers the foundation increment, not the full provider catalogue or hosted white-label launch. No deployment, staging operation or real publishing was performed.

Runtime update: the subsequent [Effect 4.2.1 stable upgrade](effect-stable-upgrade.md) records the current dependency/runtime baseline and its fresh verification. The evidence below records the original foundation implementation.

## Implemented behavior

| Area | Result | Primary implementation |
| --- | --- | --- |
| Content structures | Strict, versioned social/article/channel-message/ad-creative payloads; structured article documents and validated, escaped HTML rendering with explicit asset resolution. | [Content schemas](../../packages/core/src/domain/content.ts), [renderer](../../packages/core/src/domain/content-renderer.ts) |
| Social revisions | Immutable snapshots, optimistic draft versions, selected-versus-draft views, stable delivery identities and explicit replacement of untouched publication plans. Editing leaves queued/published receipts and provider continuation intact. | [Revision service](../../packages/services/src/post-revisions.ts), [post service](../../packages/services/src/posts.ts) |
| Approval and execution | Approval binds selected content/options and the viewed revision token. Review, replacement and worker claims share lock order; uncertain creates are not blindly replayed. Imported receipts are protected even with incomplete legacy attempt counters. | [Reviews](../../packages/services/src/reviews.ts), [worker](../../packages/worker/publish-target.ts) |
| Submission identity | Concurrent matching submission keys return one post and enqueue once, scoped to the workspace; deleted-key reuse conflicts without resurrection. | [Post service](../../packages/services/src/posts.ts) |
| Agency settings | `/agency` creates/selects agencies and saves/reloads a name/accent-color preview; explicit agency membership, first-party administration, idempotent creation and revision conflicts. | [Agency UI](../../apps/app/features/agency/agency-client.tsx), [service](../../packages/services/src/agency.ts) |
| Financial boundary | Separate personal/agency account identity and explicit financial membership. Existing subscriptions/payers remain unchanged; new agency accounts are explicitly unfunded. | [Account service](../../packages/services/src/billing-accounts.ts), [account contract](../../packages/contracts/src/billing-accounts.ts) |
| Reviewer authority | Dedicated Approver role, shared live-workspace permission derivation, restricted navigation, read-only post/calendar previews and disabled authoring/dragging. Frozen credential authority is intersected with the current role. | [Permissions](../../packages/core/src/domain/auth.ts), [UI hook](../../apps/app/shell/use-permissions.ts), [authorization](../../packages/services/src/authorization.ts) |

Shared contracts, typed client resources and production API layers include the new agency/account services. Migrations `0030`–`0033` introduce revisions, agency/brand records, the reviewer role and financial account identity. Legacy inserts/imports retain supported initialization and payer mapping; new code does not attach agency customers to a staff member's pooled personal charges.

Architecture rationale: [bound publication revisions](../adr/0001-bind-publications-to-content-revisions.md), [financial authority](../adr/0002-separate-agency-financial-authority.md).

## Validation evidence

All checks used local resources. Postgres 18 was isolated in a task-specific container on `127.0.0.1:55438`, with separate implementation/verifier databases. Final migration and integration checks used a freshly migrated disposable database; the import suite runs after other suites because its fixtures truncate tables.

| Check | Outcome | Local evidence |
| --- | --- | --- |
| Whole repository unit/test tasks | 19/19 tasks passed, with bounded task concurrency; the existing live-publishing opt-in case remains skipped. No timeout limits were weakened. | `.context/foundation-all-unit.log` |
| Whole repository typechecks | 38/38 tasks passed. Affected services were checked again after the final submission-key change. | `.context/foundation-all-typecheck.log`, `.context/foundation-final-services-typecheck.log` |
| Fresh database/service integration | 3 database tests and 77 service tests passed. | `.context/foundation-final-db-integration.log`, `.context/foundation-final-services-integration.log` |
| HTTP API and worker integration | 44 API tests and 11 worker tests passed. HTTP tests use the real routes/database with a controlled identity-verifier boundary. | `.context/foundation-final-api-integration.log`, `.context/foundation-final-worker-integration.log` |
| Legacy import integration | 5/5 tests passed against the final fresh schema, including repeat-import idempotency. | `.context/foundation-final-migrate-integration.log` |
| Browser | 95 passed, 7 existing project skips, 102 discovered; all 26 new acceptance cases passed in desktop/light and mobile/dark projects. | `.context/foundation-browser-final.log`, `apps/app/.cache/browser-report` |
| Lint and boundaries | Changed foundation source/tests pass non-mutating Biome; connection/backend/icon boundaries and all 33 forward-only migration checks pass. | `.context/foundation-changed-lint.log` |
| Production Next build | Compilation and type validation passed. Prerendering is blocked by the workspace's missing Clerk publishable key; auth validation remains enabled. | `.context/foundation-next-build.log` |

Regression proofs include red-before-fix tests for authority narrowing, missing-organization reviewer permissions, receipt deletion, concurrent submission creation and deleted-key reuse. Database races, lost responses, restart/checkpoint behavior, stale approvals, readonly calendar behavior and duplicate browser reads have dedicated acceptance cases. Fixture query-parameter history and explicit pending-response release were corrected so those tests exercise navigation intent without sleeps or generic successful endpoint fallbacks.

The browser suite substitutes auth/navigation/API transport; it is not proof of real OAuth, TLS, DNS or live provider access. No comparative performance claim is made. Local logs, reports and screenshots are ignored by Git and remain available in the workspace.

## Remaining delivery work

The next vertical publishing proof is WordPress against the article contracts, followed by the remaining destinations in the [provider matrix](launch-provider-acceptance.md). The full [delivery plan](delivery-plan.md) remains the queue and release scope.

- Article/channel/ad-creative schemas are foundation contracts; their provider adapters and complete authoring journeys are not implemented by this increment. Advertising execution remains later scope.
- Agency settings currently cover persisted display name/accent-color preview. Logo/support configuration, trusted workspace brand context, domains/TLS, branded login/mail and complete public surfaces remain the white-label workstream.
- Customer-context assignment, agency all/selected grants and account-based entitlement/usage/payment activation still require their complete vertical slices. Agency account records do not grant paid access or charge customers.
- Modern clients send edit/review revision tokens. Legacy optional-token compatibility remains; unsupported remote update operations are not replaced with new publications. Nonzero segment delays fail explicitly until durable per-segment pacing exists.
- Public API/SDK expansion, analytics/inbox expansion and later provider families retain their agreed sequencing. Existing individual behavior remains covered by regression suites.

Existing unrelated transcription work in the original workspace was preserved. Neither this report nor passing fixtures establishes completion of the full 17-provider release.
