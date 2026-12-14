# Agency domain verification

The [private API](../../packages/contracts/src/brand-domains.ts) exercises claims on a [proposed schema](../../packages/db/proposals/brand-domains.sql). It runs in the isolated test handler. The deployed app still uses the central brand path. The existing provider record, read token, zone ID, routing target, reserved platform roots and exact hostname-to-record map come from the operator. The service performs no Cloudflare writes.

## Owner workflow

Every claim response and list entry includes the authorized `agencyId`. Update the private API before the dashboard. The dashboard clears DNS instructions when the agency or TXT name differs from the selection or an existing claim changes proof during refresh or revocation. **Reload domains** reads the current list without repeating a write.

Use a full first-party session belonging to the agency owner. All five calls use POST under `/v1/agencies/:agencyId/brand/domains`.

| Operation | Body | Result |
| --- | --- | --- |
| `list` | `{}` or `{"after":"<last claim UUID>"}` | Up to ten open claims ordered by hostname, the agency ID and a nullable next cursor. Restart with `{}` if the cursor claim was revoked. |
| `claim` | `{"hostname":"app.studio.example"}` | The claim ID, unique proof, TXT record name and CNAME target. Repeating the request returns the same open challenge. |
| `status` | `{"id":"<claim UUID>"}` | Last observation and timestamps. Reads do not contact the provider. |
| `refresh` | `{"id":"<claim UUID>"}` | Fresh checks of ownership, routing, provider hostname and certificate. |
| `revoke` | `{"id":"<claim UUID>","action":"REVOKE_DOMAIN"}` | Ends routing immediately in the registry. Repeating revocation keeps the same timestamp. A new claim gets a different proof. |

The initial implementation accepts a dedicated ASCII subdomain with at least three labels. Ports, paths, wildcards, trailing dots and platform roots are rejected. Keep one TXT value at `_delulu.<hostname>` matching the proof and a direct CNAME at the customer hostname pointing to the configured target. Flattened or proxied records without a visible CNAME cannot pass this check.

The [DNS reader](https://developers.cloudflare.com/1.1.1.1/encryption/dns-over-https/make-api-requests/dns-json/) checks exact record owners. The [custom hostname lookup](https://developers.cloudflare.com/api/resources/custom_hostnames/methods/get/) must return the configured ID and hostname. [Cloudflare readiness](https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/domain-support/hostname-validation/) requires active hostname and SSL states alongside correct routing. `checkFailed` indicates unavailable or invalid evidence. A completed failed refresh clears eligibility. An interrupted refresh cannot extend the last successful check.

## Owner dashboard

In a controlled environment with the private handler installed, set `DELULU_BRAND_DOMAINS=true` on the app server to show Custom domains on the Agency page. Leave it unset on public deployments. The switch only exposes the controls. It cannot register the API, install the schema or provision a hostname.

The owner can add a hostname, copy DNS records, check each verification result and confirm revocation. If a response is lost, reload the list to inspect the saved state before trying again. Switching agencies clears the previous agency's records and cancels pending requests.

## Scheduled verification

In an isolated environment with the proposed schema, the Worker cron and Node maintenance loop use the same database lease. Both API settings must be present. Store the read-only token separately as `BRAND_DOMAIN_READ_TOKEN`. Set `BRAND_DOMAIN_RECHECKS` to a JSON object matching the operator configuration.

```json
{
  "zoneId": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "target": "edge.platform.test",
  "reservedRoots": ["platform.test"],
  "hostnameIds": {"app.studio.test": "00000000-0000-4000-8000-000000000001"}
}
```

A successful owner check enrolls that specific hostname, record, target and zone. Renewal becomes due after two minutes. Each run takes up to eight claims, checks two concurrently and releases the row locks before network access. An interrupted attempt becomes eligible after a minute. Monitor backlog before expanding beyond the pilot. Checks that miss the five-minute deadline leave the domain unroutable until verified again.

Unavailable evidence suspends routing and schedules another check in a minute for the same binding. A conclusive failed check stops renewal until the owner verifies again. A new provider record needs its own successful owner check. Revocation cancels future checks and invalidates delayed results. Clearing the settings stops new scheduled runs. Use revocation for immediate removal.

## Custom-host welcome and sign-in

The [isolated Worker](../../apps/api/src/brand-ingress.ts) has its own [configuration](../../apps/api/wrangler.brand.toml) with no public routes attached. It needs the same `BRAND_DOMAIN_RECHECKS` mapping as the scheduler, the exact HTTPS origin of the central app in `APP_BASE_URL` and read-only database access via Hyperdrive or `DATABASE_URL`. Keep provider credentials on the API. Use a direct edge route that preserves the HTTPS request URL and matching Host. Never send a customer hostname to the general API or dashboard origin.

The Worker accepts GET and HEAD for the welcome page, the connection return and help pages, their sign-in links and review redirects. It rejects forwarded hosts, conflicting authority, query strings, unknown paths and unverified hosts. Each request reads the current domain and published brand in one database snapshot. Responses are uncached and do not set cookies. The link fingerprint binds hostname, routing target, provider zone and record, claim, brand, public slug and revision. A transfer or edit invalidates old links. Reload the welcome page for the current destination.

Sign-in uses a 303 to the existing central `/b/<slug>/sign-in` page. The customer host receives no identity-provider callback or session. The central app still enforces authentication, membership and onboarding. This entry point does not implement a return to a custom domain after authentication.

## Provider connection returns

The provider continues to send the OAuth result to its registered central callback. To pilot branded returns in an isolated environment, install the proposal including `brand_connection_receipts`, configure scheduled verification and set `BRAND_CONNECTION_RETURNS` on the API to a JSON mapping such as `{"workspace_aaaaaaaaaaaa":"app.studio.test"}`. Use canonical lowercase hostnames. Keep the mapping off the public Worker. Without the mapping, existing central returns continue.

For direct browser connections the API checks the workspace's agency, active membership, account-write permission and current domain before issuing signed v3 state. It signs the provider, workspace, principal, nonce and a fingerprint of the exact binding. A database receipt claims the signed attempt once before contacting the provider. Receipt hashes remain for 21 minutes to cover the ten-minute state validity window and clock skew. Scheduled domain maintenance removes expired hashes. After an interrupted or denied attempt, start a fresh connection.

The API checks the binding again before exchange, during the account save and before issuing a successful redirect. The Worker then re-resolves the fingerprint at `/connection/<fingerprint>`. This public page offers a link back to the workspace. It carries no authorization code, state, account identity or success assertion. The signed-in app remains authoritative for the result. A brand change after the save may prevent the redirect even if the account was connected. Check the central workspace before reconnecting.

If the provider returns an error or error reason for a verified branded browser attempt, the API consumes the attempt and returns the browser to `/connection-help/<fingerprint>`. A code on the same response is never exchanged. The page gives general instructions to check Connected Accounts and start again if needed. It discloses no account, provider, error text or OAuth parameters. It makes no claim about connection status. The Worker rechecks the binding before rendering the page and again before sign-in. Deploy the Worker route before enabling the API redirect.

CLI, MCP, delegated credentials, onboarding, transfer prompts, invalid states and unverified domains keep their central paths. Provider matching also covers newly minted central states and destination selection. Keep compatibility with previously signed states lacking a provider until all minting instances have been upgraded for a full state lifetime.

## Choosing a destination

Facebook Pages, LinkedIn accounts and Google Business locations stay on the central app while the user chooses a destination. Each encrypted selection belongs to the initiating principal and signed attempt. For a configured browser return, the API verifies the workspace and current binding before listing choices. The picker displays the verified brand. Invalid choices leave the attempt available for another selection.

The API checks the binding during the save and commits a separate selection receipt in the same transaction. Competing branded selections cannot save different accounts. After a successful save, the picker compares the final return address with the one received alongside the choices. It navigates with no referrer and sends no account details to the customer host. If the destination changes, the picker stops and tells the user to check Connected Accounts.

The encrypted selection format has changed. During rollout, let existing ten-minute selections finish before switching readers, or have users restart pending authorization. Older unbound choices cannot establish the signed attempt. Saved connections are unaffected.

## Routing boundary

The registry permits one verified claim per hostname. Pending claims do not reserve it. A successful check lasts five minutes from the start of verification. Changes to the configured zone, record ID or target invalidate the previous binding. A newer check, loss of owner access or revocation prevents a delayed response from authorizing a claim.

Only call `resolveDomain` with an exact hostname from trusted ingress. A null result must not serve another agency. A binding identifies a published brand and its revision, never workspace access. Pin the claim and brand in any additional callback flow and resolve again before redirecting. The owner status response shows historical evidence. It cannot authorize an incoming request.

Production still needs journal reconciliation, provider provisioning and removal, renewal capacity testing, edge route setup, dashboard and sign-in verification with real sessions, live destination selection and callback verification and authorized DNS and certificate tests. Registry revocation alone does not delete an external hostname or certificate.

## Branded review links

For the isolated pilot, configure the API with `BRAND_REVIEW_HOSTS` using a JSON workspace-to-host mapping such as `{"workspace_aaaaaaaaaaaa":"app.studio.test"}`. Configure the same domain registry on the API and the dedicated Worker. Keep the workspace mapping on the API. This option is independent of connection returns.

When the mapped domain belongs to the workspace agency and its published brand is verified, share creation, lookup and updates return an optional `reviewUrl`. Use it unchanged for copying or opening a preview. Without a qualifying claim the dialog uses the existing central link. The original token remains available to authorized API clients.

The customer host checks the brand fingerprint and redirects to the central preview. The API authenticates the signed alias and rechecks the current domain, brand revision, link, expiry and workspace policy for viewing and feedback. A brand edit or replacement claim requires copying a fresh URL. Revoking a domain blocks its aliases. Turn off the share itself to invalidate access through the original central token as well.

Treat both URLs as private. Exclude `/review/` and `/share/` paths from request logs and analytics. The redirect carries the alias only. The central app serves the preview, member sign-in and feedback. It still needs live session and edge verification before rollout.

The Worker checks the fingerprint in the customer URL and removes it from the central alias to fit the HTTP router’s 100-character parameter limit. The API recomputes the fingerprint from the current binding when verifying the signature. If you bookmarked an older central redirect that returns 404, reopen the customer URL.

For a members-only review, `GET /v1/public/shares/:token/brand` returns only public brand details with caching disabled. It requires a valid, active alias. Standard share tokens and invalid or expired aliases receive 404. The sign-in and sign-up routes carry a random return ID. The browser keeps the alias in session storage for up to 15 minutes of return eligibility, tied to the brand and revision. Successful sign-in consumes the return and requests the preview again with the member session. If the return is missing, expired or already used, reopen the original review link.
