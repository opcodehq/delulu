import { ConflictError, NotFoundError } from "@delulu/contracts";
import { Effect, Schema } from "effect";
import type { SqlClient } from "effect/sql";

export const BillingOperationKind = Schema.Literals([
  "offer",
  "schedule",
  "reactivate",
]);
export type BillingOperationKind = typeof BillingOperationKind.Type;

export class BillingOperationFailure extends Schema.TaggedError<BillingOperationFailure>()(
  "BillingOperationFailure",
  {
    message: Schema.String,
    outcome: Schema.Literals(["rejected", "unknown"]),
  }
) {}

export const lockBillingAccount = Effect.fn("lockBillingAccount")(function* (
  sql: SqlClient.SqlClient,
  accountId: string
) {
  const rows =
    yield* sql`SELECT id FROM billing_accounts WHERE id = ${accountId} FOR UPDATE`.pipe(
      Effect.orDie
    );
  if (!rows[0]) {
    return yield* new NotFoundError({
      resource: "billing_account",
      message: "Billing account not found",
    });
  }
});

/** Call under the account/request locks, then commit before contacting a provider. */
export const claimBillingOperation = Effect.fn("claimBillingOperation")(
  function* (
    sql: SqlClient.SqlClient,
    input: {
      readonly accountId: string;
      readonly requestId: string;
      readonly operation: BillingOperationKind;
    }
  ) {
    const token = crypto.randomUUID();
    const rows =
      yield* sql`UPDATE cancellation_requests SET provider_operation = ${input.operation}, operation_token = ${token}::uuid, operation_started_at = now() WHERE id = ${input.requestId} AND billing_account_id = ${input.accountId} AND provider_operation IS NULL RETURNING id`.pipe(
        Effect.orDie
      );
    if (!rows[0]) {
      return yield* new ConflictError({
        resource: "cancellation_request",
        message:
          "A billing update is in progress or needs provider confirmation before another action",
      });
    }
    return token;
  }
);

export const requireNoBillingOperation = Effect.fn("requireNoBillingOperation")(
  function* (sql: SqlClient.SqlClient, accountId: string) {
    const rows =
      yield* sql`SELECT id FROM cancellation_requests WHERE billing_account_id = ${accountId} AND provider_operation IS NOT NULL
        UNION ALL SELECT id::text FROM billing_checkout_intents WHERE billing_account_id = ${accountId} AND provider_operation_token IS NOT NULL LIMIT 1`.pipe(
        Effect.orDie
      );
    if (rows[0]) {
      return yield* new ConflictError({
        resource: "cancellation_request",
        message:
          "A billing update needs provider confirmation before another action",
      });
    }
  }
);

/** Call after locking the account and before inserting a new workspace. */
export const requireAccountNotPurging = Effect.fn("requireAccountNotPurging")(
  function* (sql: SqlClient.SqlClient, accountId: string) {
    const rows =
      yield* sql`SELECT id FROM cancellation_requests WHERE billing_account_id = ${accountId} AND status = 'deleting' LIMIT 1`.pipe(
        Effect.orDie
      );
    if (rows[0]) {
      return yield* new ConflictError({
        resource: "billing_account",
        message:
          "Account data deletion is in progress. Wait for it to finish before creating a workspace.",
      });
    }
  }
);
