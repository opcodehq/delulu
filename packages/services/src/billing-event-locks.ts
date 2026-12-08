import { Effect } from "effect";
import type { SqlClient } from "effect/sql";

/** Call after the account lock, before reading or assigning a payment identity. */
export const lockProviderTransaction = (
  sql: SqlClient.SqlClient,
  transactionId: string
) =>
  sql`SELECT pg_advisory_xact_lock(hashtextextended(${JSON.stringify(["billing-provider-transaction", transactionId])}, 0))`.pipe(
    Effect.asVoid
  );
