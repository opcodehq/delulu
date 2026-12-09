import { ForbiddenError, NotFoundError } from "@delulu/contracts";
import type { AuthContext, UserId } from "@delulu/core";
import { BillingSubject } from "@delulu/core/domain/billing-account";
import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { requireFirstPartySession } from "./first-party-session";

export type BillingAccountLookup =
  | { readonly accountId: string }
  | { readonly workspaceId: string }
  | { readonly ownerUserId: string };

/** Resolve recorded ownership. A user/contact ID is never an agency payer. */
export const resolveBillingAccount = Effect.fn("resolveBillingAccount")(
  function* (lookup: BillingAccountLookup) {
    const sql = yield* SqlClient.SqlClient;
    const predicate =
      "accountId" in lookup
        ? sql`a.id = ${lookup.accountId}`
        : "ownerUserId" in lookup
          ? sql`a.kind = 'personal' AND a.owner_user_id = ${lookup.ownerUserId}`
          : sql`EXISTS (SELECT 1 FROM workspaces w WHERE w.id = ${lookup.workspaceId} AND w.deleted_at IS NULL AND w.billing_account_id = a.id)`;
    const rows =
      yield* sql`SELECT a.id AS account_id, a.kind, a.owner_user_id, a.agency_id FROM billing_accounts a WHERE ${predicate}`.pipe(
        Effect.orDie
      );
    if (!rows[0]) {
      return yield* new NotFoundError({
        resource: "billing_account",
        message: "Billing account not found",
      });
    }
    return yield* Schema.decodeUnknownEffect(BillingSubject)(rows[0]).pipe(
      Effect.orDie
    );
  }
);

/** Financial authority is independent of brand and customer membership. */
export const requireBillingAccountAuthority = Effect.fn(
  "requireBillingAccountAuthority"
)(function* (auth: AuthContext, accountId: string) {
  yield* requireFirstPartySession(auth);
  const account = yield* resolveBillingAccount({ accountId });
  if (account.kind === "personal") {
    if (account.ownerUserId !== auth.userId) {
      return yield* new ForbiddenError({
        message: "Only the personal payer can manage this billing account",
      });
    }
    return account;
  }
  const sql = yield* SqlClient.SqlClient;
  const members =
    yield* sql`SELECT 1 FROM billing_account_members WHERE billing_account_id = ${accountId} AND user_id = ${auth.userId} AND role IN ('owner', 'admin')`.pipe(
      Effect.orDie
    );
  if (!members[0]) {
    return yield* new ForbiddenError({
      message: "You do not have financial authority for this agency",
    });
  }
  return account;
});

/** Account status independent of actor identity; callers separately authorize. */
export const accountSubscriptionActive = Effect.fn("accountSubscriptionActive")(
  function* (accountId: string) {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ active: boolean }>`SELECT EXISTS (
    SELECT 1 FROM subscriptions s JOIN billing_accounts a ON a.id = s.billing_account_id WHERE s.billing_account_id = ${accountId}
      AND s.status IN ('active', 'trialing')
      AND (a.kind = 'personal' OR (s.plan = 'VIBE' AND s.provider_subscription_id IS NOT NULL))
      AND NOT EXISTS (SELECT 1 FROM cancellation_requests c WHERE c.billing_account_id = s.billing_account_id AND c.provider_subscription_id = s.provider_subscription_id
        AND c.status IN ('effective', 'deleting', 'deleted'))
  ) AS active`.pipe(Effect.orDie);
    return rows[0]?.active === true;
  }
);

/** Resolves purchased access from workspace ownership, never the current actor. */
export const workspaceSubscriptionActive = Effect.fn(
  "workspaceSubscriptionActive"
)(function* (workspaceId: string) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ active: boolean }>`SELECT EXISTS (
    SELECT 1 FROM workspaces w
    JOIN billing_accounts a ON a.id = w.billing_account_id
    JOIN subscriptions s ON s.billing_account_id = w.billing_account_id
    WHERE w.id = ${workspaceId} AND w.deleted_at IS NULL
      AND s.status IN ('active', 'trialing')
      AND (a.kind = 'personal' OR (s.plan = 'VIBE' AND s.provider_subscription_id IS NOT NULL))
      AND NOT EXISTS (SELECT 1 FROM cancellation_requests c
        WHERE c.billing_account_id = s.billing_account_id AND c.provider_subscription_id = s.provider_subscription_id
          AND c.status IN ('effective', 'deleting', 'deleted'))
  ) AS active`.pipe(Effect.orDie);
  return rows[0]?.active === true;
});

/** Existing user-payer billing operations cannot be applied to agency accounts. */
export const requirePersonalBillingOwner = Effect.fn(
  "requirePersonalBillingOwner"
)(function* (access: { readonly billingOwnerUserId: UserId | null }) {
  if (access.billingOwnerUserId === null) {
    return yield* new ForbiddenError({
      message: "This customer is managed by an agency billing account",
    });
  }
  return access.billingOwnerUserId;
});
