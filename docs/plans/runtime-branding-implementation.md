# Runtime branding pilot

This slice implements approved public presentation on the central app host. A
brand remains unpublished until an agency administrator enables it. Workspace
branding derives from the workspace's agency and live membership; a public slug
selects presentation only and grants no customer access.

The agency administration pages retain the default control-plane presentation
and their form state across customer selection. Customer dashboards use their
owning agency's approved appearance. Shared dialog, select, popover, sheet,
drawer, menu, hover-card and tooltip portals inherit the same scoped CSS tokens;
the default presentation continues to use the existing portal target.

## Acceptance matrix

| Flow | Required evidence |
| --- | --- |
| Settings | Owner/admin save validated public HTTPS links and theme; member denied; revision conflict preserves local edits; omitted fields preserve saved values. |
| Public entry | Published brand resolves to approved fields only; unpublished/unknown brand returns 404; forwarded-host headers do not change resolution. |
| Workspace | Personal default, two unrelated brands, explicit Approver, outsider and revoked member; agency administrator alone has no workspace access. |
| Rendering | Selected workspace changes brand without stale display; default workspace adds no branding request; broken logo has accessible fallback; light/dark and mobile preserve usable controls. |
| Failure | Failed brand read shows retry; no previous workspace brand appears while a new selection loads. |
| Boundaries | Disposable database/service/API tests, app units, browser fixtures, types, non-mutating lint and boundary checks. |

Custom domains, provider-hosted login/consent, mail senders and asynchronous
share/review links are later release gates. The central-host pilot does not
activate DNS, TLS, sender or identity-provider changes.

## Implemented behavior

- Agency owners and administrators save name, accent, light/dark logo and
  support/legal links with optimistic revision checks. Public presentation is
  disabled by default and can be revoked without changing memberships.
- Anonymous welcome pages use a stable generated slug. Their approved public
  response excludes agency ownership and financial data; successful and missing
  responses both prohibit caching. Host and forwarded-host headers do not select
  another brand.
- Customer dashboard presentation resolves through live workspace membership,
  including revocable agency grants. Approvers receive the presentation for their
  workspace; an agency administrator without customer access is denied.
- Appearance is scoped to the selected workspace. Personal workspaces keep their
  existing identity and add no brand request. Failed reads offer retry and a
  workspace switcher. Late reads cannot replace the selected customer's brand.
- Shared portal containers preserve theme tokens in overlays and retain keyboard
  focus behavior. Loading views use the selected brand. Broken logos use the
  established avatar fallback; accent text uses the higher WCAG contrast.

## Local evidence

The source baseline is `61b4696c0dca6f1f59a6c28e4d4dc61c733a4221`. Schema and
membership prerequisites from the customer-access slice were copied for local
verification and are excluded from this feature's commit.

| Check | Result | Evidence |
| --- | --- | --- |
| Affected package typechecks | 7 packages passed | `.context/runtime-branding-types.log` |
| App unit suite | 205 passed | `.context/runtime-branding-app-all-unit.log` |
| Brand domain validation | 10 passed | `packages/core/src/domain/brand.test.ts` |
| Services disposable-Postgres suite | 81 passed | `.context/runtime-branding-services-all.log` |
| API disposable-Postgres suite | 46 passed | `.context/runtime-branding-api-all.log` |
| Complete migration sequence | All 36 applied on a fresh database; branding/agency integration 8 passed | `.context/runtime-branding-complete-migrations.log`, `.context/runtime-branding-complete-services.log` |
| Focused browser acceptance | 21 passed, 1 desktop-only scenario skipped on mobile | `.context/runtime-branding-browser-focused.log` |
| Non-mutating lint | Passed for source supported by repository configuration | `.context/runtime-branding-lint.log` |
| Boundaries and migration lint | Connection, backend, icon checks and 36 forward migrations passed | `.context/runtime-branding-*-boundary.log`, `.context/runtime-branding-migration-lint.log` |

The initial complete browser run caught a test interacting before the selected
brand was ready. The test now explicitly verifies its branded precondition;
dialog, select and popover appearance/focus pass on desktop and mobile. The final
complete browser rerun is recorded in `.context/runtime-branding-browser-final.log`.

Exploratory screenshots are `.context/runtime-branding-welcome-desktop.png` and
`.context/runtime-branding-welcome-mobile-dark.png`. Browser fixtures replace
identity and API transport; they do not prove production Clerk, Next server
integration, DNS, TLS or live provider behavior. No performance improvement is
claimed; the integrated candidate is compared against the coordinator's saved
default-navigation baseline.
