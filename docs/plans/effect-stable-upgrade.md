# Effect stable upgrade

Implemented and verified locally on 2026-12-08. The active runtime baseline is **Effect 4.2.1**, replacing `4.0.0-beta.97`. Existing publishing/agency foundations and transcription work were preserved; no new product feature or deployment is claimed by this upgrade.

## Dependency and runtime baseline

- Pin `effect`, `@effect/sql-pg`, `@effect/atom-react`, `@effect/platform-browser` and `@effect/platform-node` together to `4.2.1` in the pnpm catalogue. Both Node consumers now use that catalogue; transitive Node shared packages resolve to the same version. The frozen install succeeds without changing the lockfile.
- Require Node **22.19.0 or newer**, matching the stable Node adapter. Remove the app's Node 20 binary dependency so it cannot shadow the environment's supported runtime. Keep pnpm `10.8.0`.
- Install Redis `5.12.5` for the two Node adapter consumers. Its required exports are missing from Redis 4; unrelated auth tooling retains its own Redis 4 peer instead of receiving a global override.
- Sync the required reference checkout at `~/.zuse/reference-repos/effect-smol/` to the official `Effect-TS/effect` tag `effect@4.2.1`, commit `97bb35b0d030a3423dd7ddb3517adfe7a1e4592b`. The historical directory name remains compatible with repository instructions. No application imports point into that checkout.

The stable package release still contains APIs documented upstream as unstable. Exact coordinated pins and regression verification remain necessary for later updates. Sources: [4.2.1 release](https://github.com/Effect-TS/effect/releases/tag/effect%404.2.1), [migration guidance](https://github.com/Effect-TS/effect/blob/effect%404.2.1/MIGRATION.md), [4.2 release notes](https://effect.website/blog/releases/effect/42).

## Compatibility changes

1. Replace removed `effect/unstable/*` module paths with their current exports, including `effect/http-api`. Migrate `Schema.TaggedError`, Config/CLI constructor naming and strict brand-helper typing to the stable APIs.
2. Update the JSON codec to `SchemaTransformation.transformEffect` and the current structured `InvalidValue` constructor, preserving both decoding failures and valid object/array round trips.
3. Account for the native PostgreSQL driver. Model selections accept native bigint and legacy decimal text; inserts, updates and all JSON variants retain exact decimal-string encoding, including values beyond JavaScript's safe integer range.
4. Execute trusted parameter-free SQL migration files through one server-parsed `DO`/`EXECUTE` statement. PostgreSQL retains responsibility for parsing nested functions, quotes and blocks; collision-free inner/outer dollar delimiters avoid rewriting the script. Existing transaction boundaries and rollback remain intact. No migration files or business schema were changed for this runtime upgrade.
5. Configure a client-local PostgreSQL type registry for generated `tsvector` columns. OID 3614 is retained as copied opaque binary data because domain models do not expose that database-owned column. Native repository `SELECT/RETURNING *` works, ordinary search operators remain unchanged, and no generic unknown-type fallback or process-global registry mutation is introduced.
6. Derive shared-post client results from actual decoded endpoint calls, rather than a generic response-mode union. Add populated signed-in/anonymous hook coverage; retain the existing React/Atom architecture.

The shared registry has a leaf package export so runtime composition does not have to load unrelated repository adapters. Migration/import tooling, services, email and Lambda consumers use the same client configuration. The transcription test's database-adapter mock now accounts for that configuration; network/auth side effects remain mocked there and real codec behavior is verified separately against PostgreSQL.

## Verification

Environment: Node `24.22.3`, pnpm `10.8.0`, isolated PostgreSQL 18 databases. No live publishing, staging, DNS changes or deployment was performed.

| Check | Result | Local evidence |
| --- | --- | --- |
| Frozen install and resolved peer tree | Pass; active Effect packages consistently resolve once to 4.2.1 | `.context/effect-stable-frozen-install.log`, `.context/effect-stable-peer-tree.json` |
| Node adapter runtime import | Pass after the explicit Redis peer correction | `.context/effect-stable-platform-node-import.log` |
| Repository typechecks | 38/38 tasks passed | `.context/effect-stable-typecheck.log` |
| Repository unit/test tasks | 19/19 tasks passed; existing live opt-in test remains skipped | `.context/effect-stable-unit.log` |
| Database integration | 7 passed, including new migration-script and native-type checks | `.context/effect-stable-db-integration.log` |
| Services integration | 77 passed | `.context/effect-stable-services-integration.log` |
| HTTP API integration | 44 passed | `.context/effect-stable-api-integration.log` |
| Publishing worker integration | 11 passed | `.context/effect-stable-worker-integration.log` |
| Legacy import integration | 5 passed; run after the other suites because its fixtures truncate tables | `.context/effect-stable-importer-integration.log` |
| Browser fixture build and acceptance | 95 passed, 7 unchanged project skips, 102 discovered | `.context/effect-stable-browser.log` |
| Changed source lint and boundaries | Pass for upgrade/foundation source, Workers/backend/icon boundaries; unrelated untouched transcription helper lint is outside the upgrade scope | `.context/effect-stable-lint.log`, `.context/effect-stable-*-boundary.log` |
| Cloudflare API bundle | Dry-run build passed; no upload/deployment | `.context/effect-stable-worker-build.log` |

New regressions verify malformed JSON, exact bigint JSON/write encoding, native bigint model reads, opaque search-vector fidelity and registry isolation, nested SQL/delimiter handling, DDL rollback and decoded public/authenticated shared-post results. Existing permission, revision, retry, workspace and cache cases continue to pass.

The existing production Next prerender limitation from the foundation report remains: the workspace has no Clerk publishable key. Fixture/HTTP identity boundaries do not establish actual OAuth or production auth acceptance; validation was not disabled. No comparative performance improvement is claimed.

The existing browser report path was corrected in testing documentation and CI artifact collection to match the generated report at `apps/app/testing/browser/.cache/browser-report`.

## Following work

Continue the [delivery plan](delivery-plan.md) on this stable baseline. This upgrade does not mark additional providers, custom domains, agency billing activation or the remaining hosted branding surfaces complete.
