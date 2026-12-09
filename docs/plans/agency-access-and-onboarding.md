# Agency access and onboarding

Planning revision: 2026-12-07. Q16–Q18 select explicit team/client access and self-service onboarding behavior. These are product requirements; the storage and contract mapping below remains a proposal. No implementation or live verification is claimed.

## Confirmed operating rules

- Team membership is explicit. An invitation selects a role and either all customer contexts in that agency/team or a selected subset. Brand administration alone never grants customer-data access. There is no assumed inheritance across unrelated workspaces or agencies.
- Owners/admins manage team invitations and access within their authority. Removal must revoke access and affected personal credentials immediately; it must not remove the customer's content. Pending-invite revocation and accepted-membership removal are distinct actions.
- Roles are selectable. A general invitation defaults to Member; explicitly choose Approver for sign-off-only clients. Do not treat every client as an Approver or infer a dashboard default from an API default.
- Approvers can read their assigned publishing/calendar context and approve/reject eligible pending content, with a review comment. They cannot author/publish content, manage connections/members/keys, or view agency billing, inbox or analytics. A separate discussion/commenting feature is not implied by the review comment.
- Agency administrators can create customer contexts, invite people and initiate customer account connection. Customers authorize connections to their own provider accounts. Invitations do not require the invited customer to buy an individual plan.
- Preserve the previously agreed hosted agency-branded dashboard and domain/login journeys. Those remain our product requirement; matching access/onboarding behavior does not reduce the white-label scope.

Q16 selects explicit membership and all/selected scope, replacing the earlier question's proposed automatic agency-manager membership propagation. Q17 selects configurable roles with explicit client Approver invitations, replacing the proposed universal client Approver default. Q18 selects self-service client creation/invitations/connections while retaining the already-agreed hosted branded experience.

## Domain mapping to settle before implementation

Keep these responsibilities distinct:

| Concept | Responsibility |
| --- | --- |
| Agency/team | Commercial/team ownership and explicit administration. Can contain several customer contexts. |
| Agency billing account | Purchased entitlement, authorized financial administrators and aggregate charges; separate from a staff member's personal subscription. |
| Brand | Presentation, verified domain and canonical links. Does not independently grant product or financial access. |
| Customer context | Assigned client's content, destinations, assets and workflow. Current workspace isolation must be preserved through the chosen mapping. |
| Membership/access grant | Principal, role, owning agency/team, explicit all/selected scope and lifecycle. Customer-specific access cannot widen into other agencies. |
| Invitation | Intended verified recipient, requested role/scope, expiry, single-use acceptance and revocation. Acceptance creates membership; deleting an invite later is not membership removal. |

The existing repository uses workspace as a primary authorization/data boundary. Do not rename it to a profile or collapse customer data into one workspace merely to copy terminology. D02/D03 must settle how agency/team scopes map to current customer workspaces, and whether a distinct profile layer is needed. The accepted behavior does not settle the table layout.

An all-customer access grant must be explicit and restricted to its owning agency/team. Define its behavior when new customer contexts are created, moved or transferred. A selected-customer grant must not gain other customers through a generic parent pointer. If the implementation materializes workspace memberships, preserve grant provenance and revoke only memberships supplied by that grant; separately authorized membership must not be silently destroyed.

Retain a separate default/personal experience for existing individual users. Joining an agency must not transfer personal content or charges. Customer creation is an agency-authorized operation; an invitation alone does not give a client permission to create agency-billed customer workspaces or change agency-wide settings.

## Roles and financial isolation

Define agency management authority separately from customer content capabilities. Existing owner/admin/editor/viewer roles are not a complete substitute for a client Approver or a financial-only role. Produce a capability matrix covering agency administration, customer assignment, content authoring, direct publishing, review, connection management, billing and credential management.

Current [identity repair](../../packages/services/src/identity.ts#L93) restores the user's owner membership on funded workspaces. Current [billing handlers](../../apps/api/src/billing-handlers.ts#L47) allow workspace owners to read pooled financial information. Both require an explicit agency-compatible policy; a removed agency manager must not regain access by signing in again, and a customer must not retrieve another customer's or the agency's pooled finances through an API.

Q15 remains authoritative: agencies pay us and invoice clients externally; individual subscriptions continue. Client invoice/checkout/reseller pricing is deferred. Workspace-specific usage may be exposed only under its proper scope, with agency-wide financial access separately authorized. Decide purchased-capacity allocation, financial-role authority, payment failure and offboarding policy before billing implementation.

## Onboarding and revocation contracts

1. Authorized agency administrator creates a customer context once, using stable request identity; retries cannot create duplicate customers.
2. Administrator creates an invitation with explicit recipient, role and all/selected scope. Validate every selected customer context belongs to the agency and the inviter may grant those capabilities.
3. Verified intended recipient accepts a valid invitation atomically. Expired, revoked, concurrently reused or wrong-recipient invitations must not produce membership.
4. Member enters the intended branded customer context without buying a personal plan. Authorization resolves from the agency entitlement and explicit membership/grant; host selection alone supplies no access.
5. Customer connects accounts into that context, with trusted return paths and the correct destination identity. Interrupted/replayed callbacks and wrong-context state are rejected or recovered idempotently as appropriate.
6. Removing membership or narrowing scope invalidates sessions/caches/keys as required at the next authoritative check. Stale tabs and queued work require explicit authorization/recovery policies; actor removal must not indiscriminately cancel customer-owned scheduled work.

Review-role availability does not by itself make client approval mandatory on every post, require unanimous approval, or impose author/reviewer separation. Preserve Q12/Q13 revision rules and record the workflow's required-review policy separately. Do not adopt cross-customer review authorization merely because one target of a multi-target post is accessible.

## Acceptance and parallel delivery

The contract owner supplies agency/customer identity, role/scope and invitation examples to white-label, billing and publishing owners. Those owners can implement against the accepted interface in parallel. Existing shared-file/migration leases remain in effect; these requirements do not require additional microservices.

- One user belongs to two agencies and a personal workspace; content, entitlement, usage and branding remain isolated.
- All-customer and selected-customer grants give only their declared agency scope, including after customer creation/transfer and scope changes.
- An Approver sees only assigned publishing/calendar data and cannot gain writes or financial visibility through REST, UI or alternate credentials.
- A removed member and their credentials lose access; sign-in/identity repair cannot restore it. Content and separately granted access retain the documented policy.
- Invite resend, expiry, recipient verification, revoke-versus-accept and double acceptance are exercised with real database races.
- Agency-covered clients complete branded invitation/connect/review without individual checkout. Personal users retain their current setup/subscription journey.
- Existing content/revision/review and scheduled operations remain correct through role changes and migration.

Follow [TESTING.md](../TESTING.md) and the verification skills. Fixtures alone do not establish real identity-provider mail, production routing or provider authorization acceptance.

## Agent-owned follow-through

The user delegates ordinary remaining workflow decisions to researched, documented behavior. Required review is opt-in for eligible content/workflows, not automatically mandatory for every client; retain the explicitly accepted revision/replacement rules. Research and apply documented offboarding/transfer semantics without another equivalent product question. Do not infer undocumented unanimous review or author/reviewer separation requirements.

Agents own customer-context mapping, grant provenance/materialization, the role matrix and atomic invitation/revocation design. Financial isolation, payment-failure boundaries and usage allocation must honor the agreed agency-paid offering and preserve individual subscriptions. Document the proposed account boundary and any genuine product-specific commercial consequence; only an unresolved consequential divergence requires user input. Apply the roadmap's [decision authority](platform-capability-roadmap.md#decision-authority) throughout.
