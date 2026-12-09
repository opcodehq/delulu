# White-label delivery

Planning revision: 2026-12-07. This is a proposed hosted product scope and execution order, not an implemented feature or a launch claim. It extends the [capability roadmap](platform-capability-roadmap.md) and is scheduled through the [parallel delivery plan](parallel-agent-delivery.md).

## When to do it

**Start the architecture in Phase 0, alongside publishing repairs.** Deliver a brand-settings/theme pilot on the existing app host in Phase 1. Build verified custom domains, branded login/connect and transactional journeys alongside Phases 1–2. Open self-service white-label onboarding only after the complete supported journey passes the white-label release gate. Do not wait for ads, telephony or the rest of the platform catalogue.

White-label readiness and social-feature readiness are separate release gates. A DNS or identity-provider blocker should hold the custom-domain release, not an unrelated publishing fix. Conversely, branding configuration must not be sold as complete white-labeling before login, links, mail and domain lifecycle actually work.

The planning assumption is **one hosted codebase and deployment serving multiple agency brands and customer workspaces**. Separate per-agency infrastructure, complete reseller billing and provider-owned consent branding are explicit additional decisions; none is silently required for the first branded pilot.

### Confirmed billing boundary

Q15 confirms that agencies pay the platform for their branded offering and customer workspaces, while handling their own client invoices externally. Existing individual subscriptions continue. Agency-defined customer pricing, client checkout and automated reseller invoicing are deferred. Model the agency billing relationship explicitly rather than assuming brand ownership or workspace membership grants billing authority. Review subscription entitlements, aggregate usage, quotas, billing contacts and payer changes against the current user-owned billing implementation before implementation.

Q16–Q18 select explicit team membership with all/selected customer scope, configurable invitation roles including a sign-off-only Approver, and self-service agency/customer onboarding. The [agency access and onboarding plan](agency-access-and-onboarding.md) records the precise behavior and remaining schema/policy decisions. This replaces the earlier proposed automatic manager propagation and universal client Approver default. Brand presentation or a branded host alone grants no workspace access.

### Billing and agency setup audit

Source findings require a deliberate agency billing/access design, not just a branded billing page:

- [Identity repair](../../packages/services/src/identity.ts#L93) restores a billing user's owner membership across their funded workspaces. An agency cannot safely be represented merely by a staff member's personal payer ID: personal/multiple-agency usage could pool, and removal can be reversed at sign-in. Preserve existing individual behavior through an explicit compatibility policy while separating agency billing authority from customer-workspace membership.
- [Billing access](../../apps/api/src/billing-handlers.ts#L47) permits workspace owners to read payer-wide usage/transactions. Ordinary workspace overview data also needs review for pooled billing exposure. Customer roles need workspace-scoped usage responses; hiding navigation is insufficient to establish financial isolation.
- [Organization synchronization](../../packages/services/src/clerk-sync.ts#L197) provisions creator-owned/payer workspaces without agency assignment or designated management-team population. Agency customer-workspace creation and membership provisioning need an explicit service/transaction.
- Existing workspace roles do not provide approval-only customer access without the wider authority of an admin/owner. Review-only customer behavior, if selected, needs explicit capabilities enforced by API and UI.
- [Setup progress](../../packages/services/src/setup.ts#L103) is user-global while connection/subscription setup is workspace-specific. Agency-covered clients must not be sent through an individual checkout as though they were unentitled.

Design an agency billing account and explicit billing administrators, isolated from presentation and workspace membership. Purchased capacity, optional per-customer allocations, management-team synchronization, customer capabilities, suspension/recovery and offboarding remain product policy to settle. Payer/contact changes must not silently transfer agency ownership or workspace access. Existing individual subscriptions must keep their intended behavior.

## Existing boundaries

| Source evidence | Implication |
| --- | --- |
| [Workspace model](../../packages/core/src/domain/workspace.ts#L6) has membership/billing/organization fields but no brand or verified-domain configuration. | Introduce brand ownership deliberately; parent organization is not automatic authorization. |
| [Workspace access gate](../../packages/services/src/workspace-access.ts#L57) checks credential binding, live membership, scope and subscription eligibility. | Keep it authoritative; a brand or host must never grant customer-data access. |
| [API CORS policy](../../apps/api/src/app.ts#L172), [provider redirects](../../packages/connections/src/callback-response.ts#L1) and [deployment settings](../../apps/api/wrangler.toml#L42) assume deployment-wide origins. | Centralize trusted routing/link policy before enabling customer domains. |
| [Email layout](../../packages/email/components/delulu-email-layout.tsx#L16), [logo](../../packages/design-system/components/logo.tsx#L3) and [SEO metadata](../../packages/seo/metadata.ts#L11) embed product identity. | Shared request/entity-resolved branding is needed across public, authenticated and asynchronous surfaces. |
| [Client keys](../../packages/client/src/keys.ts#L3) scope resources by workspace; [client provider](../../apps/app/shell/providers/api-client.tsx#L24) initializes a deployment URL and session context. | Add brand/API identity where needed while preserving workspace/session isolation. Test concurrent brands, not just sequential theme previews. |
| [Provider callback configuration](../../apps/api/wrangler.toml#L54) and adapter credentials are shared registrations. | Changing app appearance cannot change a platform's native consent-screen identity. |
| [Self-host build](../../deploy/self-host/Dockerfile#L26) takes public API/auth settings at build time. | Runtime multi-brand hosting is a separate concern from branding a single self-host installation. |

## Minimal contract to agree first

1. **Brand** owns presentation, canonical verified hosts, support/legal identity and permitted configuration. One agency brand may contain several customer workspaces. A user's workspace permissions remain explicit. Brand administrators manage brand settings; they gain no implicit workspace access. A workspace administrator cannot alter an agency's brand merely by owning one customer workspace.
2. **Workspace** remains the data, publishing, review and scoped-credential boundary. Define which brand owns it, transfer policy, and membership visibility on branded hosts. Decide agency-level billing separately from presentation and existing billing ownership.
3. **Public brand configuration** contains only approved display fields: name, revision, light/dark logo/icon, validated theme tokens, legal/support links and canonical app URL. Provider secrets, private sender credentials and administration are never serialized into browser configuration.
4. **Trusted host registry** maps normalized exact hostname to brand and lifecycle state. Record ownership proof, uniqueness, routing/TLS status, verification/revalidation and revocation. Unknown or unverified hosts fail safely. The platform's registered first-party hosts retain explicit default-brand behavior.
5. **Central-host pilot selection** uses a registered public brand entry path (for example `/b/<approved-brand-slug>/`) or an authenticated server-validated workspace selection. The normal platform entry remains the default brand. A public slug may select approved public presentation only; it never exposes customer data or grants membership. After login, the server validates brand/workspace membership and preserves a trusted return-path context. Same-origin selection/cache keys include brand identity. Public links derive from their owning entity; mismatched branded hosts/paths fail or use a defined trusted canonical route. Administrative previews require brand authority and cannot overwrite global defaults.
6. **Ingress and origins** trust only the verified edge host; strip/ignore caller-supplied forwarded-host headers and normalize exact registered hosts. Credentialed CORS accepts only active verified origins and explicit first-party origins. Decide and test the identity provider's authorized-party/origin policy separately from issuer verification. Never reflect an arbitrary origin because its request includes a known brand ID.
7. **Request context and canonical links** are immutable and request/entity scoped. Never modify process-wide environment variables for tenant selection. Async email, jobs, shares and billing returns resolve from recorded ownership/context, not the current caller's Host header.
8. **Identity** uses the stable existing API issuer/audience initially. Choose a supported primary/satellite or isolated identity strategy after checking the installed SDK, provider plan and required user journey. Do not derive OAuth issuer, allowed redirect or token trust from an arbitrary Host header.
9. **Callback transactions** bind trusted brand/domain identity to the existing workspace/principal/nonce/client state. Resolve allowed return destination again at completion; removed or transferred domains cannot receive stale redirects. Preserve explicit callback registration, PKCE, signature/expiry validation and CLI/MCP behavior. Current provider-connect state includes a signed nonce but does not establish atomic nonce consumption; add explicit replay/consume state with concurrent-callback tests while preserving legitimate multi-step selection and idempotent result recovery.
10. **Caching** keys public configuration/metadata by host/brand/revision as appropriate; private resource caches remain scoped to API/session/workspace and relevant brand context. Define invalidation after brand changes, domain removal and workspace transfer. Test actual CDN/SSR behavior rather than assuming an origin split is sufficient.

These are short interface decisions, not a requirement to complete the whole platform or build a universal tenancy framework. Publish additive default-brand support first; feature agents can then implement independent consumers against the accepted interface.

## Work packages and timing

| ID | Complete outcome | Start / integration prerequisites | Target boundary |
| --- | --- | --- | --- |
| WL01 | Explicit brand ownership, default-brand configuration, authority policy and canonical-link/request-context contract; existing users retain current behavior. | Start now; resolve agency/workspace/billing distinctions and reserve additive migration/API ownership. | Phase 0 |
| WL02 | Authorized brand owner saves approved name/logo/theme settings and sees the correct shell, preview and metadata after reload; other brands remain unchanged. | Accepted WL01 interface; integration requires its real authority/persistence path. | Phase 1 branded pilot on central host |
| WL03 | Brand owner provisions a domain and sees ownership, routing and certificate states; only an active eligible hostname serves that brand. | Accepted WL01 and host-lifecycle interface. DNS/TLS operations require an authorized environment. | Phases 1–2 |
| WL04 | Login, onboarding, invitations, session recovery, account connection and OAuth return to the correct authorized brand without weakening token or workspace policy. | Design against accepted brand/host/auth interface early; integrated custom-host acceptance requires WL03. | Phases 1–2 |
| WL05 | Shared provider-app identity is accurately disclosed; optional agency-owned provider registrations work only where configured and approved. | Provider-by-provider access and credential model; separate commercial/product decision. | Assess in Phase 0; launch each promised provider only after approval |
| WL06 | Queued emails/notifications and supported identity-provider invitations use approved brand template, sender and links, including retries. | WL01 interface and recorded entity ownership; custom sender requires ownership/deliverability validation. | Phase 1 central templates; Phase 2 verified senders where promised |
| WL07 | Shares/reviews, loading/errors/maintenance, legal/help, copied URLs, billing returns and agreed exports/docs use the intended supported brand. | WL01 interface; each consumer can proceed independently; custom-host paths integrate after WL03/WL04. | Phases 1–2 |
| WL08 | White-label entitlements and any agency/customer billing relationship are explicit; disabled subscriptions do not silently change brand ownership or permissions. | Product billing decision; reuse current billing/reservations. Reseller price setting/invoicing is additional scope, not assumed pilot behavior. | Phase 1 entitlement decision; later reseller billing if selected |
| WL09 | Brand owners can administer/provision/revoke domains/assets, see health/audit and recover through a controlled rollout/rollback. | Domain/config lifecycle contracts; integrated tests require real WL02/WL03 services. | Phase 2 before self-service |
| WL10 | Default brand plus two unrelated agency brands pass isolation, auth, link, accessibility, recovery and performance acceptance with exact evidence. | Test design starts now; verification follows each owning slice and repeats on the integrated candidate. | Every phase; complete before white-label GA |

### Provider control-plane constraints

Cloudflare hostname ownership and certificate validation have separate states; production eligibility also requires DNS routing to the SaaS target. Model and test all three rather than treating a successful API create response as readiness. [Hostname validation](https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/domain-support/hostname-validation/).

Clerk's documented satellite-domain approach shares a primary identity and requires sign-in/sign-up through the primary domain. It is not proof of a fully agency-branded native login on each domain; evaluate the intended experience and the installed SDK before choosing it. [Multi-domain authentication](https://clerk.com/docs/guides/dashboard/dns-domains/satellite-domains).

Provider-hosted consent, identity emails, payment pages/receipts and required legal/platform identity may need approved provider-side settings, agency-owned registrations or an explicitly disclosed limitation. Do not promise to hide these by changing application labels. Read-only API/CLI/MCP branding and optional custom API origins also require an explicit promised-surface inventory; renaming public packages or cryptographic issuers is not part of the initial plan.

## Parallel lanes after the small contract handoff

- **Brand settings/UI:** WL02, public metadata and applicable WL07 views, including tests.
- **Host/auth lifecycle:** WL03/WL04/WL09, with one owner for the shared origin/callback policy.
- **Async communications and links:** WL06 and entity-owned shares/billing links in WL07, with the same canonical-link policy.
- **Publishing and other platform features:** unrelated repairs and adapter work continue independently, consuming default-brand contracts only when needed.
- **Verification:** WL10 acceptance design starts immediately; independent checks run as each candidate becomes reviewable.

These are queues, not five simultaneously available agents. The current four-slot allocation and resource isolation rules are in the [execution plan](parallel-agent-delivery.md). Each feature owner implements the relevant persistence, API, UI and tests for one outcome; do not split one slice into separate layer-only handoffs.

## Acceptance matrix

| Boundary | Required cases | Evidence layer |
| --- | --- | --- |
| Ownership/permissions | Default plus brands A/B; two customer workspaces per brand; brand admin without workspace membership; workspace admin without brand authority; outsider; user belonging to both brands; removal/transfer. | Real database/API plus browser state transitions |
| Agency billing and onboarding | Personal plus two agency accounts for one staff user; explicit manager/client grants; removed manager signs in again; client API responses expose only authorized workspace usage; agency-covered client is not prompted to buy an individual plan; payer/contact changes preserve workspace/brand ownership. | Real database/API and real onboarding/browser boundaries |
| Host lifecycle | Unknown/spoofed Host and forwarded host, exact normalization, duplicate concurrent claims, pending/failed DNS/TLS, invalid proof, renewal failure, revoked/reassigned domain and stale cache. | Parser/service tests, disposable database races, local proxy/HTTPS; later authorized DNS/TLS acceptance |
| Branding/cache | Alternate concurrent A/B requests and sessions at identical paths; reload/prefetch/late result; default-host regression; brand revision; missing/broken logo; invalid asset/theme inputs; no private data in public cache. | Unit/SSR/component/browser plus real production-server cache checks |
| Login/connect | Signup/login/logout, expiry, invite/recovery, interrupted flow, two hosts, wrong workspace, changed/replayed state, revoked domain mid-flow, allowed registered redirects, CLI/MCP regression. | Real local server/auth-boundary tests plus separately authorized identity/provider acceptance |
| Async effects/links | Correct owning brand for email retries, share tokens, billing/recovery/upgrade links and background jobs; different host cannot relabel another brand's share. | Integration/template tests and browser/public-page cases |
| UI/accessibility | Light/dark, long brand names, mobile/desktop, reduced motion, keyboard focus, accessible names/contrast, error/loading/maintenance; retain 44px mobile targets. | Real-component browser fixtures and screenshots |
| Runtime/performance | Brand lookup failure, revoked membership, database/cache outage, bounded resolution cost and no duplicate fetches; controlled before/after measurements. | Fault injection, production build/server and serialized performance benchmark |

Fixture pages currently replace auth and Next navigation; they cannot prove TLS, cookies, real identity-provider callbacks or production Next routing. Keep those evidence layers separate. No live account connection, DNS mutation, email send or publishing is authorized merely by this planning document.

## White-label release gates

1. **Default-only seam:** existing primary host, credentials, publishing, invitations and links preserve behavior; additive migration/backfill and rollback are verified.
2. **Central-host brand pilot:** authorized internal agencies can save/render their brands; no cross-brand data/cache leakage, and the supported surface inventory is explicit.
3. **Controlled custom-domain pilot:** domain ownership, routing, TLS, auth/connect and canonical links verified on approved test domains; operator removal/rollback and default-host access remain functional.
4. **Self-service GA:** all promised surfaces, sender identities and provider constraints have evidence; provisioning/deprovisioning, renewal/revalidation, alerts, incident ownership and deletion/export policies work. Unimplemented promised surfaces block GA rather than being hidden behind a logo demo.

The execution queue assigns WL06 communication delivery to T25, WL07 generated links to T26, WL08 entitlement behavior to T27, WL09 revocation/health/rollback to T28 and WL05 connection identity disclosure to T29. T24 independently verifies the integrated supported journey; acceptance alone is not a substitute for those implementation owners.

Test results attach to an exact candidate and integrated revision. This document defines planned acceptance; no white-label implementation or test success is claimed.
