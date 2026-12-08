# Agency customer implementation

This slice adds account-owned customer workspaces, explicit access grants and
verified-recipient invitations. Agency customers have no personal payer; existing
individual workspaces retain their payer and subscription behavior. Agency
accounts remain unfunded until account-based purchase and quota activation is
implemented. Hosted publishing, media and connections cannot borrow staff plans.

Access grants are independent from brand administration and financial authority.
All-customer grants include future customers of that agency. Selected grants
include only the recorded customer IDs. Narrowing and revocation affect the next
authoritative check. Historical membership rows remain for content attribution;
the live membership view filters revoked grants. Existing direct memberships
remain independent. Overlapping grants select an explicitly granted role in this
order: admin, editor, approver, viewer. This never constructs a broader role from
combined grants. Direct workspace membership takes precedence.

Invitations expire after seven days, store only a SHA-256 token hash, and require
the intended recipient's verified email from the identity provider. Acceptance
and revocation serialize through the agency and invitation records. Pending
invitation revocation never revokes an already accepted grant. Administrators
share an invitation link; transactional invitation delivery is a later slice.

Verification matrix:

| Boundary | Acceptance assertion |
| --- | --- |
| Creation | Concurrent retries create one customer, changed payload conflicts, no personal payer or subscription inheritance |
| Authority | Brand/member status alone gives no customer access; outsiders and delegated credentials cannot administer |
| Scope | Selected grants exclude other customers/agencies; all grants include future customers |
| Revocation | Removal/narrowing immediately fails membership checks, keys revoke when last access disappears, content attribution survives |
| Invitations | Wrong/unverified recipient, expiry, revoke, double acceptance and revoke/accept race preserve single use |
| Billing/setup | Agency product writes deny unfunded accounts, customer setup skips personal checkout, workspace overview never returns pooled customer totals |
| UI | Create, selection, invite link, accept, errors/retry, role defaults, revocation and workspace/session changes |

Local fixtures do not prove identity-provider mail delivery, real OAuth or
publishing. No external send, deploy or charge is included.

## Local verification

The final additive schema migrated into a fresh disposable Postgres 18 database.
Services integration passed 83 tests, including six new agency customer cases;
HTTP API integration passed 46 tests, including two new customer contract cases.
Services unit tests passed 66 tests, including five verified-recipient checks.
Eight new browser cases passed on desktop and mobile/dark fixtures. Services,
API and app typechecks, migration lint, connection/backend/icon boundaries and
non-mutating lint for the changed source also passed.

The browser fixture uses the shared agency route-content key fix so workspace
bootstrap does not remount agency forms or discard pending invitation errors.
The integrated application must repeat these checks with the other feature
branches. This is customer access and ownership readiness; agency checkout,
account-scoped quota activation, custom-domain authentication and invitation
email delivery remain release work.
