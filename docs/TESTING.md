# Local verification

New behavior needs explicit acceptance tests. CI automatically runs committed
checks on pull requests and pushes to main; it cannot infer whether an untested
new feature is correct. No staging credentials are needed for this workflow.
Staging and real OAuth/publishing checks run only when requested.

## Setup and commands

Use Node >=22.19 and pnpm 10.8.0 from the repository root:

```sh
pnpm install --frozen-lockfile
pnpm --filter app exec playwright install --with-deps chromium
pnpm --filter app test
pnpm --filter app typecheck
pnpm verify:browser
```

The browser command builds and owns a fixture preview on **127.0.0.1:4180** by
default; keep that port free. Parallel worktrees can set `DELULU_BROWSER_PORT`
to different ports (for example, `DELULU_BROWSER_PORT=4182 pnpm verify:browser`).
The preview, test base URL and outbound-request guard use the same local origin.
Each run needs its own worktree/build/report directories; concurrent runs in the
same worktree are unsupported. The server refuses to reuse an occupied port.
Each test gets a new browser context. Chromium is pinned
through the Playwright lockfile. On a machine with Chrome already installed,
`PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/usr/bin/google-chrome pnpm verify:browser`
is available; CI uses Playwright's pinned browser instead.

For the broader repository checks:

```sh
pnpm test
pnpm typecheck
pnpm check:connections-boundary
pnpm check:backend-cutover
pnpm icons:check
pnpm check
```

`pnpm check` is non-mutating. `pnpm lint` and `pnpm format` modify files.
Report existing unrelated failures separately; do not treat them as passed.

## Coverage layers

| Layer | Where | What it verifies |
| --- | --- | --- |
| Unit/component | Feature-local `*.test.ts(x)` | Domain behavior, cache races, session isolation, OAuth reconciliation, mutations and validation |
| Browser | `apps/app/testing/browser/tests/*.browser.ts` | Real shell/pages/resource layer, navigation, cached return, errors/retry, loading, workspace selection/races, mobile viewport and reduced-motion loader |
| Database/API/worker | Existing package `test:integration` scripts | Real Postgres, service contracts, permissions and publishing jobs |
| Production build | Existing deployment/build checks | Next.js/server integration; separate from the fixture harness |

`apps/pipeline` is a separate app with its own suites. `pnpm turbo test
--filter=@delulu/pipeline` runs its routes and MCP tools against a real local D1
database. `pnpm --filter @delulu/pipeline test:browser` builds the Worker and
drives it in Chromium with a throwaway database and a stand-in for the Delulu
API on ports 4190 and 4191. Set `PIPELINE_BROWSER_PORT` to use other ports. The
stand-in copies Delulu's submission rules, so it does not prove that Delulu
accepts a post.

Browser fixtures replace authentication, Next navigation and API transport only
inside the Vite harness. Production app entrypoints never import test auth.
This suite does **not** prove Clerk middleware, Next RSC navigation, provider
callbacks or actual publishing work end-to-end. Unit tests cover deeper cache
and callback scenarios; extend browser fixtures with realistic populated data
when changing those screens.

Fixtures reject unhandled endpoints rather than silently returning empty data.
Use `page.addInitScript` to configure `window.fixtureConfig` before a page opens:
`latency` in milliseconds and `failures` mapping path suffixes to failure counts.
Tests assert no unhandled endpoints or simultaneous identical reads. Outbound
browser requests are blocked; tests cannot contact real providers. Use locators
and observable state, not fixed sleeps. `.browser.ts` keeps Playwright tests out
of Vitest discovery. No automatic retries mask flaky failures.

## Disposable database integration

Use a disposable local database, never production. The CI `postgres-integration`
job starts Postgres 18, migrates it and runs all five integration suites. Locally,
use `pnpm pg:up` with Docker and the database package's documented local env:

```sh
pnpm pg:migrate
pnpm --filter=@delulu/db test:integration
pnpm --filter=@delulu/services test:integration
pnpm --filter=@delulu/http-api test:integration
pnpm --filter=@delulu/worker test:integration
pnpm --filter=@delulu/migrate-convex test:integration
```

The local compose defaults are `DATABASE_URL=postgres://delulu:delulu@localhost:5432/delulu`
and a local-only `ENCRYPTION_SECRET`. See `apps/api/ENVIRONMENTS.md` for API configuration.
If Docker/Postgres is unavailable, report that limitation; fixture tests are not
a replacement for this layer.

### CLI review against local HTTP handlers

The API integration suite runs the review CLI with temporary credentials against
a loopback server. Read-only credentials can inspect the selection. Stale or
unauthorized decisions must leave the queue empty. A repeated valid approval
must create exactly one scheduled job. To check the compiled entry point with
the same disposable PostgreSQL setup, run from the repository root.

```sh
pnpm --filter @delulu/client build
pnpm --filter delulu-cli build
DELULU_TEST_CLI="$PWD/apps/cli/dist/index.js" pnpm --filter @delulu/http-api test:integration e2e.test.ts -t "pins CLI approval"
```

### Media in both installed SDK scenarios

Both `--api` runs exercise the local signing, quota, media, review, publishing
and reporting paths. A loopback storage fixture translates only the signed
origin and checks the path, query, conditional headers and PNG bytes. It
rejects API credentials on the PUT. The API must seal the same bytes and
retire the staging object. The fixture simulates storage and does not prove
live signature acceptance or browser CORS.

One upload receives truncated JSON after completion commits. The consumer
must recover the ready record by its saved ID with a single PUT. A separate
upload goes through review and scheduling. The reviewer checks the image ID
on the selected revision and receives 403 when requesting a new upload.
The worker must receive the expected media URL and alt text.

### JavaScript SDK

Run `pnpm --filter @delulu/sdk test:package` for the offline package check.
It runs the [Threads preview](../packages/sdk/README.md#try-a-threads-image-post)
from the installed archive with no credentials and checks that extra input
fields cannot bypass review. With a migrated disposable database, add `--api` to schedule a synthetic Threads
post through the installed SDK and local HTTP handlers. The author, reviewer
and reader run in separate Node processes with distinct workspace keys. The
check covers identical replay, a changed submission, a denied approval, a stale
revision and the approved schedule. It checks that the job carries the selected
revision, runs the worker early and expects the scheduled time back without a
provider call. It advances the worker clock to that time and delivers the same
job twice to an injected publisher, which must receive exactly one call. The reader
uses the packaged delivery report example to link the receipt to synthetic
Threads metrics. The CLI checks the same delivery with and without reporting
access. Set `DELULU_TEST_CLI="$PWD/apps/cli/dist/index.js"` after building the
client and CLI to exercise the compiled executable. Otherwise the fixture uses
the local CLI source. The external consumer also invokes the hosted MCP route
over loopback with a workspace-bound token from the disposable issuer. It
checks a foreign workspace, reads the same cached metrics and verifies HTTP
401 after revocation. The route runs inside the fixture without a Next.js
server. No live provider or real alarm is involved.

### Python SDK

With Python 3.11+, pip, setuptools 68+ and wheel installed, run
`python3 packages/python-sdk/verify.py` from the root. It checks generation
against the public OpenAPI document and tests a temporary wheel installation
outside the checkout. With the disposable database configured and migrated,
add `--api` to run the full HTTP API integration suite. CI uses this mode to
check that a workspace key with only accounts read access can list connections
and gets a 403 for posts through the installed client. It also runs the reviewed
Threads scenario with the wheel and separate author, reviewer and reader keys.

## Evidence and performance

Open the local HTML report with
`pnpm --filter app exec playwright show-report testing/browser/.cache/browser-report`.
Failed tests retain screenshots and traces under `apps/app/.cache/browser-results`.
CI uploads both directories as `browser-verification` for 14 days, even on failure.
For exploratory screenshots and baseline reports use gitignored `.context/`.

For pstack-style performance comparison, run `pnpm --filter app build:fixtures`
then `pnpm --filter app preview:fixtures`. Open `http://127.0.0.1:4180` using
`agent-browser`, obtain `agent-browser get cdp-url`, then run:

```sh
node apps/app/testing/browser/benchmark.mjs '<CDP websocket>' http://127.0.0.1:4180 .context/navigation.json
```

Compare ten runs at identical latency (default 150ms), 4x CPU, viewport, browser
and build mode. The report records the actual build mode. Preserve raw timing/request,
long-task and resource measurements. Fixture timings measure frontend work,
not real API/database latency. Do not enforce workstation timing numbers as
universal CI thresholds.

## Agent verification skills

- `delulu-verify`: acceptance-test matrix, affected automated checks and pstack
  QA's reproduce/evidence/fix/retest workflow.
- `delulu-performance`: controlled pstack-style before/after measurements.

Both are repository-local in `.agents/skills/`. They guide agents to write and
run verification; executable Playwright/Vitest checks enforce results in CI.
Neither skill authorizes staging, publishing, merging or deployment.
