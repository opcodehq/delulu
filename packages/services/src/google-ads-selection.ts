import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { digest } from "./advertising-session";
import {
  describeGoogleAdsRoot,
  directGoogleAdsCustomers,
  type GoogleAdsRoute,
  googleAdsFailure,
  managedGoogleAdsCustomers,
  verifyGoogleAdsCustomer,
} from "./google-ads";
import { selectingGoogleAds } from "./google-ads-consent";
import {
  attemptBinding,
  type GoogleAdsAttempt,
  grantBinding,
  loadAttempt,
  readCursor,
  requirePhase,
  seal,
  sealTokens,
} from "./google-ads-store";

export const listGoogleAdsRoots = Effect.fnUntraced(function* (
  input: GoogleAdsAttempt
) {
  const { row, credentials } = yield* selectingGoogleAds(input);
  const ids = yield* directGoogleAdsCustomers(credentials);
  yield* requirePhase(yield* loadAttempt(input), "selecting", row);
  return ids;
});
export const inspectGoogleAdsRoot = Effect.fnUntraced(function* (
  input: GoogleAdsAttempt,
  rootId: string
) {
  const { row, credentials } = yield* selectingGoogleAds(input);
  const account = yield* describeGoogleAdsRoot(credentials, rootId);
  yield* requirePhase(yield* loadAttempt(input), "selecting", row);
  return account;
});
export const listGoogleAdsClients = Effect.fnUntraced(function* (
  input: GoogleAdsAttempt,
  rootId: string,
  cursor?: string
) {
  const { row, credentials } = yield* selectingGoogleAds(input);
  const key = yield* digest(JSON.stringify([attemptBinding(row), rootId]));
  const after = yield* readCursor(key, cursor);
  const page = yield* managedGoogleAdsCustomers(credentials, rootId, after);
  const nextCursor = page.nextPageToken
    ? yield* seal({ key, after: page.nextPageToken })
    : null;
  yield* requirePhase(yield* loadAttempt(input), "selecting", row);
  return { accounts: page.accounts, nextCursor };
});

export const completeGoogleAds = Effect.fnUntraced(function* (
  input: GoogleAdsAttempt,
  route: GoogleAdsRoute
) {
  const sql = yield* SqlClient.SqlClient;
  const { row, credentials, tokens } = yield* selectingGoogleAds(input);
  const account = yield* verifyGoogleAdsCustomer(credentials, route);
  const { customerId, loginCustomerId } = account;
  const grantId = crypto.randomUUID();
  const encrypted = yield* sealTokens(
    grantBinding({
      ...account,
      grantId,
      workspaceId: row.workspaceId,
      revisionId: row.revisionId,
    }),
    tokens
  );
  const expires =
    tokens.refreshExpiresAt === null ? null : new Date(tokens.refreshExpiresAt);
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const current = yield* loadAttempt(input, true);
      yield* requirePhase(current, "selecting", row);
      const saved =
        yield* sql`INSERT INTO google_ad_accounts (workspace_id,customer_id,login_customer_id,grant_id,revision_id,name,currency,time_zone,test_account,encrypted_token,refresh_expires_at)
 VALUES (${row.workspaceId},${customerId},${loginCustomerId},${grantId},${row.revisionId},${account.name},${account.currency},${account.timeZone},${account.testAccount},${encrypted},${expires})
 ON CONFLICT (workspace_id,customer_id) DO NOTHING RETURNING grant_id`;
      if (!saved.length) {
        return yield* googleAdsFailure("conflict");
      }
      const completed =
        yield* sql`UPDATE google_ad_attempts SET phase='completed',encrypted_payload=NULL,grant_id=${grantId},customer_id=${customerId},login_customer_id=${loginCustomerId}
 WHERE id=${row.id} AND expires_at>clock_timestamp() RETURNING id`;
      if (!completed.length) {
        return yield* googleAdsFailure("expired");
      }
      return {
        phase: "completed",
        receipt: { grantId, customerId, loginCustomerId },
      } as const;
    })
  );
});
