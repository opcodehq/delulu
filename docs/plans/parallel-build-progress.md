# Parallel feature implementation

Started 2026-12-08 after the stable dependency baseline. This ledger records
implementation and verification separately; it is not a complete launch claim.

## Isolation and ownership

The original workspace and its uncommitted files remain intact. A local source
snapshot, `61b4696c0dca6f1f59a6c28e4d4dc61c733a4221`, supplies the exact same
foundation to each worktree. The snapshot excludes archived workspace files.
No remote branch or deployment is created by this setup.

| Owner | Branch/worktree | Migration | Test database | Browser port |
| --- | --- | --- | --- | --- |
| Agency/customer implementation | `zuse/agency-customers`, `/home/zuse/worktrees/agency-customers` | 0034 | `parallel_agency` | 4181 |
| Article/WordPress implementation | `zuse/wordpress-articles`, `/home/zuse/worktrees/wordpress-articles` | 0035 | `parallel_articles` | 4183 |
| Runtime brand implementation | `zuse/runtime-branding`, `/home/zuse/worktrees/runtime-branding` | 0036 | `parallel_branding` | 4182 |
| Integration and independent verification | `zuse/publishing-and-agency-foundations`, original workspace | integration only | `parallel_root` | 4180 |

These are separate Git worktrees on one machine. The available session tools
do not expose cloud-workspace provisioning. Each worktree has separate build,
dependency and evidence directories. Database names isolate tests in the
existing local Postgres 18 container on port 55438. Heavy builds are limited
to two concurrent runners.

## Frozen integration seams

- Customer workspaces carry an agency and an authoritative billing account;
  they cannot inherit a staff member's personal subscription or financial data.
  Existing personal workspaces retain their payer relationship. Agency funding
  is an explicit state, not inferred from membership.
- Article services authorize through the existing workspace guard and persist
  separate CMS connections, article revisions and publication operations.
  A remote update is explicit; uncertain create results cannot be resent blindly.
- Brand presentation derives from approved public configuration or the selected
  authorized workspace's agency. A slug, theme or hostname grants no data access.
- Migration IDs are reserved per owner. The integrator resolves shared exports,
  handler registration and navigation, then reruns consumer tests.

## Integration acceptance matrix

| Outcome | Normal/populated | Empty/failure/retry | Permissions/transitions | Verification |
| --- | --- | --- | --- | --- |
| Agency customers | Create customer, scoped staff/client membership, invitations | Unfunded agency, expired/used invite, concurrent grant | Two agencies plus personal account, selected/all access, revocation and later sign-in | Implemented; author checks and integrated Postgres/API/browser checks passed |
| Articles | Draft save/reload, selected revision, explicit publication/update | Provider refusal, timeout/unknown outcome, repeated execution | Wrong workspace, stale draft, revoked connection | Implemented with hosted quota gate; author provider assertions and integrated Postgres/API/browser checks passed |
| Runtime brands | Published public entry and owned workspace shell | Unpublished/missing brand, failed lookup/retry, missing logo | Two brands, switching workspaces, default-brand reset, outsider | Implemented central-host pilot; author checks and integrated API/browser checks passed |
| Pinterest destinations | Selected board/section, authored link, title and image alt text | Missing/inaccessible board, lost create response, malformed receipt | Connection-bound settings, immutable selected versus editable draft | New adapter, codec, real Postgres and browser assertions |
| Draft intent | Save an incomplete draft with a retained date | Reject scheduling without required destination | Preserve existing selected scheduled/published content and review policy | Real Postgres regression; no publication job on draft save |
| Browser isolation | Distinct worktrees serve their selected loopback ports | Invalid ports fail; occupied ports cannot be reused | Outbound requests remain blocked; each report is worktree-local | Port parsing tests passed; simultaneous 4180/4182 servers and browser suites observed |
| Paid account cutover | Verified purchase activates the recorded agency payer; product writes charge that account | Concurrent limits, lost provider responses, recovery and fresh empty setup | Financial-role revocation, personal plus two-agency isolation, cancellation and purge | Combined type, unit, Postgres/API/worker and desktop/mobile checks passed |
| Guarded storage | Declared-size upload, immutable selected source and one final object | Lost response, malformed size, failed retirement, in-flight purge race | No client capability for a final key; account and workspace checks surround settlement | Transport unit, actual Worker runtime and combined product checks passed |

Staging, real OAuth/publishing, email delivery and DNS/TLS mutation remain
separate opt-in acceptance. Fixture tests do not establish these live outcomes.

## First integrated candidate

The three feature commits are customer ownership `5f0ecc98`, articles
`7d818da8` and runtime presentation `18d4d8f6`. The integration snapshot is
`cea3fba41a1d292aa894a2efc554a75125b56bcd`, source tree
`72c42c2419b028a6e0a72129b68be97df803a5ac`. It also includes the coordinator's
Pinterest destination and draft-intent fixes and configurable browser origin.
The original workspace branch/index and archived files remain preserved.
Integration resolved shared fixture dispatch, API registration and resource
exports while retaining each feature's behavior.

Independent integrated checks passed:

- All 38 repository typecheck tasks and all 19 unit/test tasks.
- All 36 migrations on a fresh database, followed by 174 integration tests:
  database 7, services 100, API 50, publisher 12 and importer 5. Importer ran last.
- Browser acceptance: 128 passed, eight documented desktop/mobile skips, zero
  retries. This includes agency customer access, article editing, two-brand
  isolation, overlays/focus, saved destinations and existing publishing/review
  regressions.
- Non-mutating Biome checks passed for 117 files covered by the repository
  configuration; 128 source paths were supplied. Existing excluded design-system
  primitives were checked through types, review and real-component browser cases.
- Connection/backend/icon boundaries, migration lint and the API Worker dry-run
  bundle passed. The dry run did not deploy.

Evidence is under `.context/parallel-all-*`, `.context/parallel-api-build.log`
and `.context/parallel-*-boundary.log`. The post-validation source tree matches
that candidate exactly. Feature reports describe local/provider evidence and
remaining live limitations:

- [Customer ownership and access](agency-customer-implementation.md).
- [Article publishing](article-publishing-implementation.md).
- [Runtime presentation](runtime-branding-implementation.md).

This is a tested foundation, not full hosted branding or all-provider readiness.
Hosted article mutations remain gated until actual account quota enforcement
lands. Self-hosted WordPress requires guarded Node HTTPS; the Worker runtime does
not claim that capability. OAuth registration, custom domains/TLS, native branded
identity/mail and live publishing still require their corresponding implementation
and separate acceptance. Existing workspace configuration lacks the Clerk public
key needed to finish a production Next prerender; fixture evidence does not
replace that real identity/server gate.

## Paid-account cutover verified locally

New worktrees start from the integrated candidate, with separate databases and
unchanged four-agent concurrency:

| Owner | Branch/worktree | Owned outcome |
| --- | --- | --- |
| Financial purchase | `zuse/agency-account-funding`, `/home/zuse/worktrees/account-funding` | Authoritative account records/resolver, existing catalog checkout and verified payment activation |
| Product accounting | `zuse/account-product-quotas`, `/home/zuse/worktrees/account-product-quotas` | Atomic post/article/destination/media quotas, API/DM budgets and publishing worker accounting |
| Cancellation/recovery | `zuse/account-cancellation`, `/home/zuse/worktrees/account-cancellation` | Account-scoped suspension, recovery, retained data and notification audiences |
| Coordinator | Original workspace | Contract review, migration upgrades, integration and independent verification |

Migration 0037 is owned by the financial lane. It backfills the existing ledger
and subscription tables rather than adding agency-only duplicates. Migration
0038 is reserved for account activity and durable cancellation provider-operation
claims. The billing account is derived from recorded workspace ownership; a
caller cannot nominate another account to pay. The pilot reuses existing catalog
prices and limits. Agency compute credit remains explicitly outside this cutover.

Independent upgrade testing reproduced a missing-account backfill case in the
first 0037 candidate: a valid legacy subscriber without a workspace. The upgrade
failed its non-null constraint and rolled back without changing the disposable
database. The corrected migration passed on that same seed. A second regression
rejects changing an existing financial account through a null legacy identity.
Evidence: `.context/billing-upgrade-before.log`,
`.context/billing-upgrade-after.log` and
`.context/billing-account-move-denied.log`.

Purchased agency access requires a verified active account subscription. Hosted
article publishing has an explicit opt-in flag, disabled by default. No live
checkout, charge, refund, notification, retained-data purge or deployment is
performed by local verification.

The financial, product and cancellation lanes are integrated through commits
`60b1caff`, `6c64ba29` and `69f17f45`, together with transport `885d8904`.
The tested local snapshot is `f92b6750dd22d81f2c908902a0af622c9dc2ec2a`, tree
`e963fb32add78d74588acd2367fdae48bca588c7`. The post-verification source matched
that tree exactly; this evidence report was updated afterward. The original
branch, HEAD, index and archived files remain preserved. A local candidate ref
retains the integrated work; nothing was pushed.

Final integrated acceptance passed:

- All 42 migrations on a second fresh disposable database, with sequence lint.
- All 38 repository typecheck tasks and all 19 unit/test tasks.
- 245 Postgres/runtime integration cases: database 7, services 160, API 58,
  publisher 15 and importer 5. This includes actual local workerd upload execution.
- 162 desktop/mobile browser cases, eight existing documented skips and zero
  retries, across the complete 170-case suite.
- Non-mutating Biome on all 106 code/configuration files changed by this cutover;
  connection/backend/icon boundaries and the final API Worker dry-run bundle.

Cross-review reproduced and corrected financial account reassignment through
legacy identities, concurrent receipt ownership, wrong-agency billing links,
delegated financial access, stale purge counters, and an article image racing
the actual reclamation job. The latter failed deterministically before its fix;
both create and save now validate images under the same account fence as cleanup.
Unknown provider outcomes retain their durable operation or quota hold rather
than expiring into an automatic retry. Purge batches perform storage work outside
database transactions, preserve uncertain cleanup state, and cannot clear the
usage of a later subscription generation.

Evidence: `.context/account-final-candidate.json`,
`.context/account-final-source-check.json`, `.context/account-final-types.log`,
`.context/account-final-unit.log`, `.context/account-all-*-integration.log`,
`.context/account-all-integration-results.json`, `.context/account-all-browser.log`,
`.context/account-final-lint.log`, `.context/account-final-api-build.log` and
`.context/account-retention-{desktop,mobile}.png`. Feature detail:

- [Financial purchase and account isolation](agency-account-funding.md).
- [Product accounting and upload protocol](account-product-quota-implementation.md).
- [Cancellation, retention and delivery outcomes](account-retention-implementation.md).

This completes the locally verified account foundation. Custom branded domains,
native branded authentication and mail, remaining destination adapters, agency
compute budgets, operator reconciliation UI and remote compute destruction are
separate work. Hosted article enablement, live provider/storage acceptance and
the existing production identity-build gate still require their stated rollout
conditions. No full white-label or all-destination readiness is claimed.

## Navigation performance evidence

Ten-run fixture benchmarks used the built application, Chrome 158, a 1440×900
viewport, fourfold CPU throttling and 150ms fixture latency. Request counts
remained 7/1/1/0/0 for startup/posts/calendar/analytics/return. The first integrated candidate's
JavaScript transfer was 2,388,533 bytes versus 2,335,947 bytes in the baseline.

An initial calendar median rose from 500.5ms to 643ms. Repeating the old source
also changed its median materially. A subsequent paired run in the same browser
measured baseline/candidate startup at 507.5/482.5ms and calendar at 667/599ms.
This does not establish a repeatable rendering regression or an improvement;
host variance prevents either claim. No source change was made to chase one
measurement. Raw evidence is in `.context/parallel-navigation-*.json`.

The guarded upload transport also runs in actual local workerd. That test caught
an unsupported fetch redirect mode before integration. The corrected mode rejects
redirect responses, and the Worker test proves streamed exact-length final writes
and zero-byte staging retirement. Thirty-one transport unit cases cover response
loss, immutable identity, integrity failures and a purge racing an in-flight write.
See [the transport contract](guarded-upload-transport.md). Live R2 and bucket CORS
remain separate acceptance.
