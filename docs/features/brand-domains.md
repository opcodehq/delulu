# Agency domain verification

The [private API](../../packages/contracts/src/brand-domains.ts) exercises claims on a [proposed schema](../../packages/db/proposals/brand-domains.sql). It runs in the isolated test handler. The deployed app still uses the central brand path. The existing provider record, read token, zone ID, routing target, reserved platform roots and exact hostname-to-record map come from the operator. The service performs no Cloudflare writes.

## Owner workflow

Use a full first-party session belonging to the agency owner. All four calls use POST under `/v1/agencies/:agencyId/brand/domains`.

| Operation | Body | Result |
| --- | --- | --- |
| `claim` | `{"hostname":"app.studio.example"}` | The claim ID, unique proof, TXT record name and CNAME target. Repeating the request returns the same open challenge. |
| `status` | `{"id":"<claim UUID>"}` | Last observation and timestamps. Reads do not contact the provider. |
| `refresh` | `{"id":"<claim UUID>"}` | Fresh checks of ownership, routing, provider hostname and certificate. |
| `revoke` | `{"id":"<claim UUID>","action":"REVOKE_DOMAIN"}` | Ends routing immediately in the registry. Repeating revocation keeps the same timestamp. A new claim gets a different proof. |

The initial implementation accepts a dedicated ASCII subdomain with at least three labels. Ports, paths, wildcards, trailing dots and platform roots are rejected. Keep one TXT value at `_delulu.<hostname>` matching the proof and a direct CNAME at the customer hostname pointing to the configured target. Flattened or proxied records without a visible CNAME cannot pass this check.

The [DNS reader](https://developers.cloudflare.com/1.1.1.1/encryption/dns-over-https/make-api-requests/dns-json/) checks exact record owners. The [custom hostname lookup](https://developers.cloudflare.com/api/resources/custom_hostnames/methods/get/) must return the configured ID and hostname. [Cloudflare readiness](https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/domain-support/hostname-validation/) requires active hostname and SSL states alongside correct routing. `checkFailed` indicates unavailable or invalid evidence. A completed failed refresh clears eligibility. An interrupted refresh cannot extend the last successful check.

## Routing boundary

The registry permits one verified claim per hostname. Pending claims do not reserve it. A successful check lasts five minutes from the start of verification. Changes to the configured zone, record ID or target invalidate the previous binding. A newer check, loss of owner access or revocation prevents a delayed response from authorizing a claim.

Only call `resolveDomain` with an exact hostname from trusted ingress. A null result must not serve another agency. A binding identifies a published brand and its revision, never workspace access. Persist the claim and brand IDs with any future callback transaction and resolve again before redirecting. The owner status response shows historical evidence. It cannot authorize an incoming request.

Production still needs journal reconciliation, provider provisioning and removal, automated rechecks, trusted ingress, the owner dashboard, sign-in and callback integration, and authorized DNS and certificate tests. Registry revocation alone does not delete an external hostname or certificate.
