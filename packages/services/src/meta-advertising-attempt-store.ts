import {
  type MetaMode,
  MetaReceipt as receiptSchema,
  MetaAttemptId as uuid,
} from "@delulu/contracts/meta-advertising";

import { Effect, Redacted, Schema } from "effect";
import { SqlClient } from "effect/sql";
import {
  type AdvertisingSession,
  advertisingSession,
  digest,
} from "./advertising-session";
import { type MetaApp, metaError } from "./meta-advertising";

export type MetaSession = AdvertisingSession;
export interface MetaAttempt extends MetaSession {
  attemptId: string;
  proof: string;
}

type Phase =
  | "pending"
  | "issuing"
  | "received"
  | "selecting"
  | "cancelled"
  | "completed"
  | "expired"
  | "uncertain";
interface Revision {
  revisionId: string;
  appId: string;
  redirectUri: string;
  encryptedSecret: string;
}
export interface Snapshot extends Revision {
  mode: MetaMode;
  id: string;
  workspaceId: string;
  userId: string;
  phase: Phase;
  expiresAt: Date;
  encryptedToken: string | null;
  tokenDeadline: Date | null;
  completionId: string | null;
  receipt: unknown;
  stateHash: string;
  revoked: boolean;
}

export const binding = (row: Snapshot) => [
  "meta-ads",
  1,
  row.workspaceId,
  row.userId,
  row.id,
  row.revisionId,
  row.mode,
];
export const {
  seal,
  unseal,
  authorize: authorizeMeta,
  readCursor: readMetaCursor,
} = advertisingSession(metaError);

// Installation runs only through the private control plane. Grant access never
// follows a new secret implicitly. Rotating the application pins a new revision.
export const installMetaRevision = Effect.fnUntraced(function* (
  workspaceId: string,
  app: MetaApp
) {
  const sql = yield* SqlClient.SqlClient;
  const uri = URL.parse(app.redirectUri);
  if (
    !uri ||
    uri.protocol !== "https:" ||
    uri.username ||
    uri.password ||
    uri.hash ||
    uri.search ||
    !Redacted.value(app.secret)
  ) {
    return yield* metaError("invalid");
  }
  const revisionId = crypto.randomUUID();
  const secret = yield* seal({
    workspaceId,
    revisionId,
    appId: app.appId,
    redirectUri: app.redirectUri,
    secret: Redacted.value(app.secret),
  });
  yield* sql.withTransaction(
    Effect.gen(function* () {
      const active =
        yield* sql`SELECT id FROM workspaces WHERE id=${workspaceId} AND deleted_at IS NULL FOR UPDATE`;
      if (!active.length) {
        return yield* metaError("denied");
      }
      yield* sql`UPDATE meta_ad_app_revisions SET revoked_at=clock_timestamp() WHERE workspace_id=${workspaceId} AND revoked_at IS NULL`;
      yield* sql`UPDATE meta_ad_grants SET encrypted_token=NULL
        WHERE workspace_id=${workspaceId} AND encrypted_token IS NOT NULL`;
      yield* sql`UPDATE meta_ad_attempts SET phase='cancelled',encrypted_token=NULL,token_deadline=NULL
        WHERE workspace_id=${workspaceId} AND phase IN ('pending','issuing','received','selecting')`;
      yield* sql`INSERT INTO meta_ad_app_revisions (id, workspace_id,app_id,redirect_uri,encrypted_secret)
      VALUES (${revisionId},${workspaceId},${app.appId},${app.redirectUri},${secret})`;
    })
  );
  return revisionId;
});

export const pinnedApp = Effect.fnUntraced(function* (
  workspaceId: string,
  row: Revision
) {
  const value = yield* unseal(row.encryptedSecret);
  const schema = Schema.Struct({
    workspaceId: Schema.Literal(workspaceId),
    revisionId: Schema.Literal(row.revisionId),
    appId: Schema.Literal(row.appId),
    redirectUri: Schema.Literal(row.redirectUri),
    secret: Schema.NonEmptyString,
  });
  if (!Schema.is(schema)(value)) {
    return yield* metaError("invalid");
  }
  return {
    appId: row.appId,
    redirectUri: row.redirectUri,
    secret: Redacted.make(value.secret),
  };
});

/**
 * Gives a workspace the platform's Meta app on first use and follows a rotated
 * secret or return address. A workspace with its own app keeps it.
 */
export const ensureMetaApp = Effect.fnUntraced(function* (
  input: MetaSession,
  app: MetaApp
) {
  const sql = yield* SqlClient.SqlClient;
  yield* authorizeMeta(input);
  const current = Effect.gen(function* () {
    const [row] =
      yield* sql<Revision>`SELECT id AS revision_id,app_id,redirect_uri,encrypted_secret
        FROM meta_ad_app_revisions WHERE workspace_id=${input.workspaceId} AND revoked_at IS NULL`;
    if (!row) {
      return false;
    }
    if (row.appId !== app.appId) {
      return true;
    }
    const saved = yield* pinnedApp(input.workspaceId, row);
    return (
      saved.redirectUri === app.redirectUri &&
      Redacted.value(saved.secret) === Redacted.value(app.secret)
    );
  });
  if (yield* current) {
    return;
  }
  yield* sql.withTransaction(
    Effect.gen(function* () {
      // Concurrent first connections must agree on one revision.
      yield* sql`SELECT id FROM workspaces WHERE id=${input.workspaceId} FOR UPDATE`;
      yield* authorizeMeta(input);
      if (!(yield* current)) {
        yield* installMetaRevision(input.workspaceId, app);
      }
    })
  );
});

export const loadAttempt = Effect.fnUntraced(function* (
  input: MetaAttempt,
  lock = false
) {
  const sql = yield* SqlClient.SqlClient;
  if (
    !(Schema.is(uuid)(input.attemptId) && input.proof) ||
    input.proof.length > 128
  ) {
    return yield* metaError("denied");
  }
  const proof = yield* digest(input.proof);
  yield* authorizeMeta(input, lock);
  const rows =
    yield* sql<Snapshot>`SELECT a.id,a.workspace_id,a.user_id,a.revision_id,a.mode,a.expires_at,a.state_hash,
    a.encrypted_token,a.token_deadline,a.completion_id,a.receipt,
    r.app_id,r.redirect_uri,r.encrypted_secret,r.revoked_at IS NOT NULL AS revoked,
    CASE WHEN a.phase IN ('completed','cancelled','expired','uncertain') THEN a.phase
      WHEN a.expires_at<=clock_timestamp() OR a.token_deadline<=clock_timestamp() THEN 'expired'
      WHEN a.phase='issuing' AND a.claimed_at<=clock_timestamp()-interval '60 seconds' THEN 'uncertain'
      ELSE a.phase END AS phase
    FROM meta_ad_attempts a JOIN meta_ad_app_revisions r ON a.revision_id=r.id AND r.workspace_id=a.workspace_id
    WHERE a.id=${input.attemptId} AND a.workspace_id=${input.workspaceId} AND a.user_id=${input.auth.userId}
      AND a.proof_hash=${proof} ${lock ? sql`FOR UPDATE OF a FOR SHARE OF r` : sql``}`;
  const row = rows[0];
  if (!row) {
    return yield* metaError("denied");
  }
  return row;
});

export const requirePhase = Effect.fnUntraced(function* (
  row: Snapshot,
  phase: Phase,
  original?: Snapshot
) {
  if (row.phase === "expired") {
    return yield* metaError("expired");
  }
  if (row.phase === "uncertain") {
    return yield* metaError("uncertain");
  }
  if (row.revoked) {
    return yield* metaError("denied");
  }
  if (
    row.phase !== phase ||
    (original &&
      (row.mode !== original.mode ||
        row.revisionId !== original.revisionId ||
        row.encryptedSecret !== original.encryptedSecret ||
        row.encryptedToken !== original.encryptedToken ||
        row.appId !== original.appId ||
        row.redirectUri !== original.redirectUri))
  ) {
    return yield* metaError("conflict");
  }
});

export const safeStatus = Effect.fnUntraced(function* (row: Snapshot) {
  if (row.phase === "completed") {
    const receipt = yield* Schema.decodeUnknownEffect(receiptSchema)(
      row.receipt
    ).pipe(Effect.mapError(() => metaError("invalid")));
    if (
      receipt.completionId !== row.completionId ||
      new Set(receipt.accountIds).size !== receipt.accountIds.length
    ) {
      return yield* metaError("invalid");
    }
    return { phase: "completed", receipt } as const;
  }
  return {
    ...(row.mode === "manage" ? { management: true as const } : {}),
    phase: row.revoked ? "cancelled" : row.phase,
  } as const;
});

// A sweep also removes abandoned encrypted credentials when the browser never returns.
export const retireMetaAttempts = Effect.fnUntraced(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql`WITH due AS (
      SELECT id FROM meta_ad_attempts
      WHERE phase IN ('pending','issuing','received','selecting')
      AND (expires_at<=clock_timestamp() OR token_deadline<=clock_timestamp()
        OR (phase='issuing' AND claimed_at<=clock_timestamp()-interval '60 seconds'))
      ORDER BY expires_at LIMIT 100 FOR UPDATE SKIP LOCKED
    )
    UPDATE meta_ad_attempts a SET encrypted_token=NULL, token_deadline=NULL,
      phase=CASE WHEN phase='issuing' THEN 'uncertain' ELSE 'expired' END
      FROM due WHERE a.id=due.id RETURNING a.id`;
  return rows.length;
});

// The private maintenance entry point deletes token material in bounded batches.
// Keep the account row so an operator can still identify and reconnect it.
export const retireMetaCredentials = Effect.fn("MetaAds.retireCredentials")(
  function* () {
    const sql = yield* SqlClient.SqlClient;
    const attempts = yield* retireMetaAttempts();
    yield* sql`WITH due AS (
       SELECT workspace_id,revision FROM meta_ad_campaigns
       WHERE phase='previewed' AND validated_at<=statement_timestamp()-interval '15 minutes'
       ORDER BY validated_at LIMIT 100 FOR UPDATE SKIP LOCKED
    ) DELETE FROM meta_ad_campaigns c USING due
      WHERE c.workspace_id=due.workspace_id AND c.revision=due.revision`;
    const expired = yield* sql`WITH due AS (
   SELECT id FROM meta_ad_grants
   WHERE encrypted_token IS NOT NULL AND expires_at<=statement_timestamp()
   ORDER BY expires_at,id LIMIT 100 FOR UPDATE SKIP LOCKED
 )
 UPDATE meta_ad_grants g SET encrypted_token=NULL
 FROM due WHERE g.id=due.id RETURNING g.id`;
    return { attempts, grants: expired.length };
  }
);
