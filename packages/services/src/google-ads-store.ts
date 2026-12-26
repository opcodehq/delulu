import { Effect, Redacted, Schema } from "effect";
import { SqlClient } from "effect/sql";
import {
  type AdvertisingSession,
  advertisingSession,
  digest,
} from "./advertising-session";
import { type GoogleAdsRoute, googleAdsFailure } from "./google-ads";
import { type GoogleAdsApp, validGoogleAdsApp } from "./google-ads-oauth";

export const { authorize, seal, unseal, readCursor } =
  advertisingSession(googleAdsFailure);
export const uuid = Schema.String.check(Schema.isUUID(4));
export interface GoogleAdsAttempt extends AdvertisingSession {
  attemptId: string;
  proof: string;
}
export interface Revision {
  workspaceId: string;
  revisionId: string;
  encryptedApp: string;
}
export interface AttemptRow extends Revision {
  id: string;
  userId: string;
  stateHash: string;
  phase:
    | "pending"
    | "issuing"
    | "uncertain"
    | "selecting"
    | "completed"
    | "cancelled"
    | "expired";
  encryptedPayload: string | null;
  grantId: string | null;
  customerId: string | null;
  loginCustomerId: string | null;
}

// Private control-plane operation. Replacing the app invalidates outstanding
// consent attempts and clears old credentials without rewriting account history.
export const installGoogleAdsApp = Effect.fnUntraced(function* (
  workspaceId: string,
  app: GoogleAdsApp
) {
  if (!validGoogleAdsApp(app)) {
    return yield* googleAdsFailure("invalid");
  }
  const sql = yield* SqlClient.SqlClient;
  const revisionId = crypto.randomUUID();
  const encrypted = yield* seal({
    kind: "google-app",
    workspaceId,
    revisionId,
    clientId: app.clientId,
    redirectUri: app.redirectUri,
    clientSecret: Redacted.value(app.clientSecret),
  });
  yield* sql.withTransaction(
    Effect.gen(function* () {
      const active =
        yield* sql`SELECT id FROM workspaces WHERE id=${workspaceId} AND deleted_at IS NULL FOR UPDATE`;
      if (!active.length) {
        return yield* googleAdsFailure("denied");
      }
      yield* sql`INSERT INTO google_ad_apps (workspace_id,revision_id,encrypted_app) VALUES (${workspaceId},${revisionId},${encrypted})
 ON CONFLICT (workspace_id) DO UPDATE SET revision_id=EXCLUDED.revision_id,encrypted_app=EXCLUDED.encrypted_app`;
      yield* sql`UPDATE google_ad_attempts SET phase='cancelled',encrypted_payload=NULL WHERE workspace_id=${workspaceId} AND phase IN ('pending','issuing','selecting')`;
      yield* sql`UPDATE google_ad_accounts SET encrypted_token=NULL,refreshing_at=NULL WHERE workspace_id=${workspaceId} AND encrypted_token IS NOT NULL`;
    })
  );
  return revisionId;
});

export const readApp = Effect.fnUntraced(function* (row: Revision) {
  const data = yield* unseal(row.encryptedApp);
  const schema = Schema.Struct({
    kind: Schema.Literal("google-app"),
    workspaceId: Schema.Literal(row.workspaceId),
    revisionId: Schema.Literal(row.revisionId),
    clientId: Schema.NonEmptyString,
    redirectUri: Schema.NonEmptyString,
    clientSecret: Schema.NonEmptyString,
  });
  if (!Schema.is(schema)(data)) {
    return yield* googleAdsFailure("invalid");
  }
  return {
    clientId: data.clientId,
    redirectUri: data.redirectUri,
    clientSecret: Redacted.make(data.clientSecret),
  };
});

/**
 * Gives a workspace the platform's Google app on first use and follows a
 * rotated secret or return address. A workspace with its own app keeps it.
 */
export const ensureGoogleAdsApp = Effect.fnUntraced(function* (
  input: AdvertisingSession,
  app: GoogleAdsApp
) {
  const sql = yield* SqlClient.SqlClient;
  yield* authorize(input);
  const current = Effect.gen(function* () {
    const [row] =
      yield* sql<Revision>`SELECT workspace_id,revision_id,encrypted_app
        FROM google_ad_apps WHERE workspace_id=${input.workspaceId}`;
    if (!row) {
      return false;
    }
    const saved = yield* readApp(row);
    return (
      saved.clientId !== app.clientId ||
      (saved.redirectUri === app.redirectUri &&
        Redacted.value(saved.clientSecret) === Redacted.value(app.clientSecret))
    );
  });
  if (yield* current) {
    return;
  }
  yield* sql.withTransaction(
    Effect.gen(function* () {
      // Concurrent first connections must agree on one revision.
      yield* sql`SELECT id FROM workspaces WHERE id=${input.workspaceId} FOR UPDATE`;
      yield* authorize(input);
      if (!(yield* current)) {
        yield* installGoogleAdsApp(input.workspaceId, app);
      }
    })
  );
});

export const loadAttempt = Effect.fnUntraced(function* (
  input: GoogleAdsAttempt,
  lock = false
) {
  if (
    !(Schema.is(uuid)(input.attemptId) && input.proof) ||
    input.proof.length > 128
  ) {
    return yield* googleAdsFailure("denied");
  }
  const sql = yield* SqlClient.SqlClient;
  const proofHash = yield* digest(input.proof);
  yield* authorize(input, lock);
  const [row] =
    yield* sql<AttemptRow>`SELECT a.id,a.workspace_id,a.user_id,a.revision_id,a.state_hash,a.encrypted_payload,
 a.grant_id,a.customer_id,a.login_customer_id,r.encrypted_app,
 CASE WHEN a.phase IN ('completed','uncertain','expired','cancelled') THEN a.phase
 WHEN a.revision_id<>r.revision_id THEN 'cancelled'
 WHEN a.phase='issuing' AND a.claimed_at<=clock_timestamp()-interval '60 seconds' THEN 'uncertain'
 WHEN a.expires_at<=clock_timestamp() THEN 'expired' ELSE a.phase END AS phase
 FROM google_ad_attempts a JOIN google_ad_apps r USING (workspace_id)
 WHERE a.id=${input.attemptId} AND a.workspace_id=${input.workspaceId} AND a.user_id=${input.auth.userId} AND a.proof_hash=${proofHash}
 ${lock ? sql`FOR SHARE OF r FOR UPDATE OF a` : sql``}`;
  if (!row) {
    return yield* googleAdsFailure("denied");
  }
  return row;
});

export const requirePhase = Effect.fnUntraced(function* (
  row: AttemptRow,
  phase: AttemptRow["phase"],
  original?: AttemptRow
) {
  if (row.phase === "expired" || row.phase === "uncertain") {
    return yield* googleAdsFailure(row.phase);
  }
  if (
    row.phase !== phase ||
    (original &&
      (original.revisionId !== row.revisionId ||
        original.encryptedApp !== row.encryptedApp ||
        original.encryptedPayload !== row.encryptedPayload))
  ) {
    return yield* googleAdsFailure("conflict");
  }
});

export const attemptBinding = (
  row: Pick<
    AttemptRow,
    "workspaceId" | "revisionId" | "userId" | "id" | "stateHash"
  >
) =>
  JSON.stringify([
    "google-attempt",
    row.workspaceId,
    row.revisionId,
    row.userId,
    row.id,
    row.stateHash,
  ]);
export const grantBinding = (
  row: GoogleAdsRoute & {
    workspaceId: string;
    revisionId: string;
    grantId: string;
  }
) =>
  JSON.stringify([
    "google-grant",
    row.workspaceId,
    row.revisionId,
    row.grantId,
    row.customerId,
    row.loginCustomerId,
  ]);

const tokenData = Schema.Struct({
  measurement: Schema.optional(Schema.Boolean),
  binding: Schema.String,
  accessToken: Schema.NonEmptyString,
  accessExpiresAt: Schema.Int,
  refreshToken: Schema.NonEmptyString,
  refreshExpiresAt: Schema.NullOr(Schema.Int),
});
export const readTokens = Effect.fnUntraced(function* (
  encrypted: string | null,
  binding: string
) {
  const value = yield* unseal(encrypted ?? "");
  if (!Schema.is(tokenData)(value) || value.binding !== binding) {
    return yield* googleAdsFailure("invalid");
  }
  return {
    measurement: value.measurement === true,
    accessToken: Redacted.make(value.accessToken),
    refreshToken: Redacted.make(value.refreshToken),
    accessExpiresAt: value.accessExpiresAt,
    refreshExpiresAt: value.refreshExpiresAt,
  };
});
export function sealTokens(
  binding: string,
  tokens: {
    measurement: boolean;
    accessToken: Redacted.Redacted<string>;
    refreshToken: Redacted.Redacted<string>;
    accessExpiresAt: number;
    refreshExpiresAt: number | null;
  }
) {
  return seal({
    binding,
    measurement: tokens.measurement,
    accessToken: Redacted.value(tokens.accessToken),
    refreshToken: Redacted.value(tokens.refreshToken),
    accessExpiresAt: tokens.accessExpiresAt,
    refreshExpiresAt: tokens.refreshExpiresAt,
  });
}

export const retireGoogleAdsCredentials = Effect.fnUntraced(function* () {
  const sql = yield* SqlClient.SqlClient;
  const attempts =
    yield* sql`WITH due AS (SELECT id FROM google_ad_attempts WHERE phase IN ('pending','issuing','selecting')
 AND (expires_at<=clock_timestamp() OR (phase='issuing' AND claimed_at<=clock_timestamp()-interval '60 seconds'))
 ORDER BY expires_at LIMIT 100 FOR UPDATE SKIP LOCKED)
 UPDATE google_ad_attempts a SET phase=CASE WHEN phase='issuing' THEN 'uncertain' ELSE 'expired' END,encrypted_payload=NULL
 FROM due WHERE a.id=due.id RETURNING a.id`;
  const accounts =
    yield* sql`WITH due AS (SELECT grant_id FROM google_ad_accounts WHERE encrypted_token IS NOT NULL AND
 (refresh_expires_at<=clock_timestamp() OR refreshing_at<=clock_timestamp()-interval '60 seconds')
 ORDER BY refresh_expires_at LIMIT 100 FOR UPDATE SKIP LOCKED)
 UPDATE google_ad_accounts a SET encrypted_token=NULL,refreshing_at=NULL FROM due WHERE a.grant_id=due.grant_id RETURNING a.grant_id`;
  return { attempts: attempts.length, accounts: accounts.length };
});
