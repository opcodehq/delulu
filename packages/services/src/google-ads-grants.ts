import { Clock, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { type AdvertisingSession, digest } from "./advertising-session";
import {
  type GoogleAdsRoute,
  googleAdsFailure,
  googleAdsId,
} from "./google-ads";
import { issueGoogleAdsToken } from "./google-ads-oauth";
import {
  googleAdsAssets,
  googleAdsCampaigns,
  googleAdsDeliverySettings,
  googleAdsReport,
  googleConversionActions,
  googleReportStatement,
  reportQuery,
} from "./google-ads-reports";
import {
  authorize,
  grantBinding,
  type Revision,
  readApp,
  readCursor,
  readTokens,
  seal,
  sealTokens,
  uuid,
} from "./google-ads-store";

interface Selection {
  customerId: string;
  grantId: string;
}
export interface SavedAccount extends Revision, GoogleAdsRoute {
  grantId: string;
  currency: string;
  timeZone: string;
  testAccount: boolean;
  encryptedToken: string;
}
const validSelection = (selection: Selection) =>
  Schema.is(uuid)(selection.grantId) &&
  Schema.is(googleAdsId)(selection.customerId);

export const listLinkedGoogleAds = Effect.fnUntraced(function* (
  input: AdvertisingSession,
  after?: string
) {
  if (after !== undefined && !Schema.is(googleAdsId)(after)) {
    return yield* googleAdsFailure("invalid");
  }
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* authorize(input, true);
      const rows = yield* sql<
        GoogleAdsRoute & {
          grantId: string;
          name: string | null;
          currency: string;
          timeZone: string;
          testAccount: boolean;
          access: "retired" | "expired" | "connected";
          refreshExpiresAt: Date | null;
        }
      >`SELECT a.customer_id,a.login_customer_id,a.grant_id,a.name,a.currency,a.time_zone,a.test_account,a.refresh_expires_at,
 CASE WHEN a.revision_id<>r.revision_id THEN 'retired'
 WHEN a.encrypted_token IS NULL OR a.refresh_expires_at<=statement_timestamp() OR a.refreshing_at<=statement_timestamp()-interval '60 seconds' THEN 'expired'
 ELSE 'connected' END AS access
 FROM google_ad_accounts a JOIN google_ad_apps r USING(workspace_id)
 WHERE a.workspace_id=${input.workspaceId} AND a.customer_id>${after ?? ""}
 ORDER BY a.customer_id LIMIT 26`;
      return {
        accounts: rows.slice(0, 25).map((row) => ({
          ...row,
          refreshExpiresAt: row.refreshExpiresAt?.toISOString() ?? null,
        })),
        nextCursor: rows.length > 25 ? rows[24]!.customerId : null,
      };
    })
  );
});

export const disconnectGoogleAds = Effect.fnUntraced(function* (
  input: AdvertisingSession,
  selection: Selection
) {
  if (!validSelection(selection)) {
    return yield* googleAdsFailure("invalid");
  }
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* authorize(input, true);
      const deleted =
        yield* sql`DELETE FROM google_ad_accounts WHERE workspace_id=${input.workspaceId} AND customer_id=${selection.customerId} AND grant_id=${selection.grantId} RETURNING grant_id`;
      if (deleted.length) {
        yield* sql`UPDATE google_ad_spend_approvals
          SET revoked_at=clock_timestamp(),revoked_by=${input.auth.userId}
          WHERE workspace_id=${input.workspaceId} AND customer_id=${selection.customerId}
            AND grant_id=${selection.grantId} AND used_at IS NULL
            AND revoked_at IS NULL AND expires_at>clock_timestamp()`;
      }
      return { disconnected: deleted.length === 1 };
    })
  );
});

export const loadAccount = Effect.fnUntraced(function* (
  input: AdvertisingSession,
  selection: Selection,
  lock = false
) {
  if (!validSelection(selection)) {
    return yield* googleAdsFailure("invalid");
  }
  const sql = yield* SqlClient.SqlClient;
  yield* authorize(input, lock);
  const [row] = yield* sql<
    SavedAccount & { refreshingAt: Date | null }
  >`SELECT a.workspace_id,a.customer_id,a.login_customer_id,a.grant_id,a.revision_id,a.encrypted_token,
 a.currency,a.time_zone,a.test_account,a.refreshing_at,r.encrypted_app FROM google_ad_accounts a JOIN google_ad_apps r USING(workspace_id,revision_id)
 WHERE a.workspace_id=${input.workspaceId} AND a.customer_id=${selection.customerId} AND a.grant_id=${selection.grantId}
 AND a.encrypted_token IS NOT NULL AND (a.refresh_expires_at IS NULL OR a.refresh_expires_at>clock_timestamp()) ${lock ? sql`FOR SHARE OF a,r` : sql``}`;
  if (!row) {
    return yield* googleAdsFailure("denied");
  }
  if (row.refreshingAt) {
    return yield* googleAdsFailure("conflict");
  }
  return row;
});

export const credentialsFor = Effect.fnUntraced(function* (
  input: AdvertisingSession,
  row: SavedAccount,
  purpose: "ads" | "measurement" = "ads"
) {
  const binding = grantBinding(row);
  const tokens = yield* readTokens(row.encryptedToken, binding);
  if (purpose === "measurement" && !tokens.measurement) {
    return yield* googleAdsFailure("denied");
  }
  const app = yield* readApp(row);
  const now = yield* Clock.currentTimeMillis;
  if (tokens.refreshExpiresAt !== null && tokens.refreshExpiresAt <= now) {
    return yield* googleAdsFailure("expired");
  }
  if (
    tokens.accessExpiresAt > now + 30_000 ||
    (tokens.accessExpiresAt > now &&
      tokens.accessExpiresAt === tokens.refreshExpiresAt)
  ) {
    return {
      developerToken: app.developerToken,
      accessToken: tokens.accessToken,
    };
  }
  // Only the claimant may persist a rotated refresh token. No transaction
  // spans the provider request. Abandoned claims require fresh consent.
  const sql = yield* SqlClient.SqlClient;
  const claim = yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* authorize(input, true);
      return yield* sql`UPDATE google_ad_accounts SET refreshing_at=clock_timestamp()
 WHERE workspace_id=${row.workspaceId} AND grant_id=${row.grantId} AND revision_id=${row.revisionId}
 AND encrypted_token=${row.encryptedToken} AND refreshing_at IS NULL RETURNING grant_id`;
    })
  );
  if (!claim.length) {
    return yield* googleAdsFailure("conflict");
  }
  const issued = yield* issueGoogleAdsToken(app, tokens).pipe(Effect.result);
  if (issued._tag === "Failure") {
    if (issued.failure.reason === "denied") {
      yield* sql`UPDATE google_ad_accounts SET encrypted_token=NULL,refreshing_at=NULL WHERE grant_id=${row.grantId} AND encrypted_token=${row.encryptedToken}`;
    }
    return yield* issued.failure;
  }
  const encrypted = yield* sealTokens(binding, issued.success);
  const expires =
    issued.success.refreshExpiresAt === null
      ? null
      : new Date(issued.success.refreshExpiresAt);
  const saved =
    yield* sql`UPDATE google_ad_accounts SET encrypted_token=${encrypted},refreshing_at=NULL,refresh_expires_at=${expires}
 WHERE grant_id=${row.grantId} AND encrypted_token=${row.encryptedToken} AND refreshing_at>clock_timestamp()-interval '60 seconds' RETURNING grant_id`;
  if (!saved.length) {
    return yield* googleAdsFailure("conflict");
  }
  yield* loadAccount(input, row);
  return {
    developerToken: app.developerToken,
    accessToken: issued.success.accessToken,
  };
});

type Report = Omit<typeof reportQuery.Type, "pageToken">;
export const readLinkedGoogleAds = Effect.fnUntraced(function* (
  input: AdvertisingSession,
  selection: Selection,
  report:
    | Report
    | "conversionActions"
    | "assets"
    | "campaigns"
    | "ads"
    | "adGroups",
  cursor?: string
) {
  if (
    report !== "ads" &&
    report !== "adGroups" &&
    report !== "assets" &&
    report !== "conversionActions" &&
    report !== "campaigns" &&
    !Schema.is(reportQuery)(report)
  ) {
    return yield* googleAdsFailure("invalid");
  }
  const row = yield* loadAccount(input, selection);
  const statement =
    typeof report === "string" ? report : googleReportStatement(report);
  const key = yield* digest(
    JSON.stringify([grantBinding(row), input.auth.userId, statement])
  );
  const pageToken = yield* readCursor(key, cursor);
  const credentials = yield* credentialsFor(input, row);
  const { nextPageToken, ...page } =
    report === "adGroups" || report === "ads"
      ? yield* googleAdsDeliverySettings(credentials, row, report, pageToken)
      : report === "campaigns"
        ? yield* googleAdsCampaigns(credentials, row, pageToken)
        : report === "conversionActions"
          ? yield* googleConversionActions(credentials, row, pageToken)
          : report === "assets"
            ? yield* googleAdsAssets(credentials, row, pageToken)
            : yield* googleAdsReport(credentials, row, {
                ...report,
                pageToken,
              });
  const nextCursor = nextPageToken
    ? yield* seal({ key, after: nextPageToken })
    : null;
  yield* recheckAccount(input, row, page.account);
  return { ...page, nextCursor };
});

export const recheckAccount = Effect.fnUntraced(function* (
  input: AdvertisingSession,
  row: SavedAccount,
  account: Pick<SavedAccount, "currency" | "timeZone" | "testAccount">
) {
  const current = yield* loadAccount(input, row);
  if (
    grantBinding(current) !== grantBinding(row) ||
    current.encryptedApp !== row.encryptedApp ||
    account.currency !== current.currency ||
    account.timeZone !== current.timeZone ||
    account.testAccount !== current.testAccount
  ) {
    return yield* googleAdsFailure("conflict");
  }
});
