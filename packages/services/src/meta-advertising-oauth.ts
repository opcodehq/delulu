import {
  MetaAccessMode,
  type MetaMode,
  MetaReceipt as receiptSchema,
} from "@delulu/contracts/meta-advertising";
import { Effect, Equal, Redacted, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { digest } from "./advertising-session";
import { randomTokenBase64Url, timingSafeEqual } from "./crypto";
import {
  authorizationUrl,
  exchangeCode,
  inspectUserToken,
  metaAccounts,
  metaError,
} from "./meta-advertising";
import {
  authorizeMeta,
  binding,
  loadAttempt,
  type MetaAttempt,
  type MetaSession,
  pinnedApp,
  readMetaCursor,
  requirePhase,
  type Snapshot,
  safeStatus,
  seal,
  unseal,
} from "./meta-advertising-attempt-store";
import {
  lockMetaGrants,
  removeUnusedMetaGrants,
  withdrawMetaBudgets,
} from "./meta-advertising-grants";

const stateDigest = (mode: MetaMode, state: string) =>
  digest(JSON.stringify(["meta-consent", mode, state]));
export const startMetaAds = Effect.fnUntraced(function* (
  input: MetaSession,
  mode: MetaMode = "report"
) {
  if (!Schema.is(MetaAccessMode)(mode)) {
    return yield* metaError("invalid");
  }
  const sql = yield* SqlClient.SqlClient;
  yield* authorizeMeta(input);
  const rows = yield* sql<
    Pick<Snapshot, "revisionId" | "appId" | "redirectUri" | "encryptedSecret">
  >`SELECT id AS revision_id,app_id,redirect_uri,encrypted_secret FROM meta_ad_app_revisions
    WHERE workspace_id=${input.workspaceId} AND revoked_at IS NULL`;
  const revision = rows[0];
  if (!revision) {
    return yield* metaError("denied");
  }
  const app = yield* pinnedApp(input.workspaceId, revision);
  const attemptId = crypto.randomUUID();
  const proof = randomTokenBase64Url();
  const state = randomTokenBase64Url();
  const stateHash = yield* stateDigest(mode, state);
  const proofHash = yield* digest(proof);
  const saved = yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* authorizeMeta(input, true);
      return yield* sql<{
        expiresAt: Date;
      }>`INSERT INTO meta_ad_attempts (id,workspace_id,user_id,revision_id,mode,state_hash,proof_hash)
      SELECT ${attemptId},workspace_id,${input.auth.userId},id,${mode},${stateHash},${proofHash}
      FROM meta_ad_app_revisions WHERE id=${revision.revisionId} AND workspace_id=${input.workspaceId}
      AND encrypted_secret=${revision.encryptedSecret} AND revoked_at IS NULL FOR SHARE RETURNING expires_at`;
    })
  );
  if (!saved[0]) {
    return yield* metaError("conflict");
  }
  return {
    attemptId,
    proof,
    url: authorizationUrl(app, state, mode),
    expiresAt: saved[0].expiresAt.toISOString(),
  };
});

export const metaAdsStatus = Effect.fnUntraced(function* (input: MetaAttempt) {
  return yield* safeStatus(yield* loadAttempt(input));
});

export const cancelMetaAds = Effect.fnUntraced(function* (input: MetaAttempt) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const row = yield* loadAttempt(input, true);
      if (row.phase === "completed") {
        return yield* metaError("conflict");
      }
      yield* sql`UPDATE meta_ad_attempts SET phase='cancelled', encrypted_token=NULL,token_deadline=NULL WHERE id=${row.id}`;
      return { phase: "cancelled" } as const;
    })
  );
});

const tokenPayload = Schema.Struct({
  binding: Schema.Array(Schema.Union([Schema.String, Schema.Number])),
  token: Schema.NonEmptyString,
});
const readToken = Effect.fnUntraced(function* (row: Snapshot) {
  const value = yield* unseal(row.encryptedToken ?? "");
  if (
    !(
      Schema.is(tokenPayload)(value) &&
      Equal.equals(value.binding, binding(row))
    )
  ) {
    return yield* metaError("invalid");
  }
  return Redacted.make(value.token);
});

// Only repeat the read-only token inspection, never a code exchange.
export const resumeMetaAds = Effect.fnUntraced(function* (input: MetaAttempt) {
  const sql = yield* SqlClient.SqlClient;
  const row = yield* loadAttempt(input);
  if (row.phase !== "received") {
    return yield* safeStatus(row);
  }
  yield* requirePhase(row, "received");
  const app = yield* pinnedApp(input.workspaceId, row);
  const token = yield* readToken(row);
  yield* requirePhase(yield* loadAttempt(input), "received", row);
  const grant = yield* inspectUserToken(app, token, row.mode);
  const encrypted = yield* seal({
    binding: binding(row),
    token: Redacted.value(token),
    ...grant,
  });
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const current = yield* loadAttempt(input, true);
      if (current.phase !== "received") {
        return yield* safeStatus(current);
      }
      yield* requirePhase(current, "received", row);
      const deadline = new Date(grant.expiresAt);
      const changed =
        yield* sql`UPDATE meta_ad_attempts SET phase='selecting', encrypted_token=${encrypted},token_deadline=${deadline}
      WHERE id=${row.id} AND expires_at>clock_timestamp() AND ${deadline}::timestamptz>clock_timestamp() RETURNING id`;
      if (!changed.length) {
        return yield* metaError("expired");
      }
      return {
        ...(row.mode === "manage" ? { management: true as const } : {}),
        phase: "selecting",
      } as const;
    })
  );
});

export const acceptMetaCode = Effect.fnUntraced(function* (
  input: MetaAttempt,
  state: string,
  code: string
) {
  const sql = yield* SqlClient.SqlClient;
  const row = yield* loadAttempt(input);
  if (
    !code ||
    code.length > 4096 ||
    !timingSafeEqual(yield* stateDigest(row.mode, state), row.stateHash)
  ) {
    return yield* metaError("denied");
  }
  yield* requirePhase(row, "pending");
  const app = yield* pinnedApp(input.workspaceId, row);
  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* requirePhase(yield* loadAttempt(input, true), "pending", row);
      const claimed =
        yield* sql`UPDATE meta_ad_attempts SET phase='issuing',claimed_at=clock_timestamp()
      WHERE id=${row.id} AND expires_at>clock_timestamp() RETURNING id`;
      if (!claimed.length) {
        return yield* metaError("expired");
      }
    })
  );
  const token = yield* exchangeCode(app, code).pipe(
    Effect.mapError(() => metaError("uncertain"))
  );
  // Persist the acknowledged credential before any further provider request.
  const encrypted = yield* seal({
    binding: binding(row),
    token: Redacted.value(token),
  });
  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* requirePhase(yield* loadAttempt(input, true), "issuing", row);
      const changed =
        yield* sql`UPDATE meta_ad_attempts SET phase='received',encrypted_token=${encrypted}
      WHERE id=${row.id} AND expires_at>clock_timestamp() AND claimed_at>clock_timestamp()-interval '60 seconds' RETURNING id`;
      if (!changed.length) {
        return yield* metaError("uncertain");
      }
    })
  );
  return yield* resumeMetaAds(input);
});

const verified = Schema.Struct({
  ...tokenPayload.fields,
  subject: Schema.NonEmptyString,
  expiresAt: Schema.Int,
});
const selectedToken = Effect.fnUntraced(function* (row: Snapshot) {
  yield* requirePhase(row, "selecting");
  const value = yield* unseal(row.encryptedToken ?? "");
  if (
    !(
      Schema.is(verified)(value) && Equal.equals(value.binding, binding(row))
    ) ||
    value.expiresAt !== row.tokenDeadline?.getTime()
  ) {
    return yield* metaError("invalid");
  }
  const token = Redacted.make(value.token);
  const app = yield* pinnedApp(row.workspaceId, row);
  return { app, token, subject: value.subject, expiresAt: value.expiresAt };
});

export const listMetaAccounts = Effect.fnUntraced(function* (
  input: MetaAttempt,
  cursor?: string
) {
  const row = yield* loadAttempt(input);
  const { app, token, expiresAt } = yield* selectedToken(row);
  const key = yield* digest(
    JSON.stringify([
      ...binding(row),
      row.expiresAt.getTime(),
      expiresAt,
      row.encryptedToken,
    ])
  );
  const after = yield* readMetaCursor(key, cursor);
  const reader = yield* metaAccounts(app, token, row.mode);
  yield* requirePhase(yield* loadAttempt(input), "selecting", row);
  const { accounts, next } = yield* reader.list(after);
  const nextCursor = next ? yield* seal({ key, after: next }) : null;
  yield* requirePhase(yield* loadAttempt(input), "selecting", row);
  return { accounts, nextCursor };
});

type Selection = typeof receiptSchema.Type;
const replay = Effect.fnUntraced(function* (
  row: Snapshot,
  selection: Selection
) {
  const result = yield* safeStatus(row);
  if (
    result.phase !== "completed" ||
    !Equal.equals(result.receipt, selection)
  ) {
    return yield* metaError("conflict");
  }
  return result.receipt;
});

export const completeMetaAds = Effect.fnUntraced(function* (
  input: MetaAttempt,
  selection: Selection
) {
  yield* Schema.decodeUnknownEffect(receiptSchema)(selection, {
    onExcessProperty: "error",
  }).pipe(Effect.mapError(() => metaError("invalid")));
  if (new Set(selection.accountIds).size !== selection.accountIds.length) {
    return yield* metaError("invalid");
  }
  const receipt = {
    completionId: selection.completionId.toLowerCase(),
    accountIds: [...selection.accountIds].sort(),
  };
  const sql = yield* SqlClient.SqlClient;
  const row = yield* loadAttempt(input);
  if (row.phase === "completed") {
    return yield* replay(row, receipt);
  }
  const { app, token, subject, expiresAt } = yield* selectedToken(row);
  const reader = yield* metaAccounts(app, token, row.mode);
  const beforeRead = yield* loadAttempt(input);
  if (beforeRead.phase === "completed") {
    return yield* replay(beforeRead, receipt);
  }
  yield* requirePhase(beforeRead, "selecting", row);
  const accounts = yield* Effect.forEach(
    receipt.accountIds,
    (id) =>
      Effect.gen(function* () {
        if (Math.min(row.expiresAt.getTime(), expiresAt) <= Date.now()) {
          return yield* metaError("expired");
        }
        return yield* reader.verify(id);
      }),
    { concurrency: 4 }
  );
  const afterRead = yield* loadAttempt(input);
  if (afterRead.phase === "completed") {
    return yield* replay(afterRead, receipt);
  }
  yield* requirePhase(afterRead, "selecting", row);
  const confirmed = yield* inspectUserToken(app, token, row.mode);
  if (confirmed.subject !== subject) {
    return yield* metaError("denied");
  }
  const grantId = crypto.randomUUID();
  const deadline = new Date(Math.min(confirmed.expiresAt, expiresAt));
  const encrypted = yield* seal({
    provider: "meta",
    mode: row.mode,
    workspaceId: row.workspaceId,
    revisionId: row.revisionId,
    grantId,
    subject,
    token: Redacted.value(token),
    expiresAt: deadline.getTime(),
  });
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const current = yield* loadAttempt(input, true);
      if (current.phase === "completed") {
        return yield* replay(current, receipt);
      }
      yield* requirePhase(current, "selecting", row);
      // Reconnecting overlapping accounts must not leave an orphaned credential.
      yield* lockMetaGrants(row.workspaceId);
      const existing =
        yield* sql`SELECT id FROM meta_ad_attempts WHERE workspace_id=${row.workspaceId} AND completion_id=${receipt.completionId}`;
      if (existing.length) {
        return yield* metaError("conflict");
      }
      yield* sql`INSERT INTO meta_ad_grants(id,workspace_id,revision_id,mode,subject,encrypted_token,expires_at)
      VALUES(${grantId},${row.workspaceId},${row.revisionId},${row.mode},${subject},${encrypted},${deadline})`;
      const replaced = yield* sql<{ accountId: string; grantId: string }>`
        SELECT account_id,grant_id FROM meta_ad_accounts WHERE workspace_id=${row.workspaceId}
          AND account_id IN ${sql.in(receipt.accountIds)} ORDER BY account_id FOR UPDATE`;
      yield* withdrawMetaBudgets(input, replaced);
      for (const item of accounts) {
        yield* sql`INSERT INTO meta_ad_accounts(workspace_id,account_id,grant_id,name,currency,time_zone,account_status)
        VALUES(${row.workspaceId},${item.id},${grantId},${item.name},${item.currency},${item.timeZone},${item.status})
        ON CONFLICT(workspace_id,account_id) DO UPDATE SET pixel_id=NULL,pixel_revision=NULL,encrypted_pixel=NULL,grant_id=excluded.grant_id,name=excluded.name,
          currency=excluded.currency,time_zone=excluded.time_zone,account_status=excluded.account_status`;
      }
      yield* removeUnusedMetaGrants(row.workspaceId);
      const changed =
        yield* sql`UPDATE meta_ad_attempts SET phase='completed',completion_id=${receipt.completionId},
      receipt=${JSON.stringify(receipt)}::jsonb,encrypted_token=NULL,token_deadline=NULL
      WHERE id=${row.id} AND expires_at>clock_timestamp() AND ${deadline}::timestamptz>clock_timestamp()
      RETURNING id`;
      if (!changed.length) {
        return yield* metaError("expired");
      }
      return receipt;
    })
  );
});

export {
  ensureMetaApp,
  installMetaRevision,
  retireMetaAttempts,
  retireMetaCredentials,
} from "./meta-advertising-attempt-store";
export {
  approveMetaBudget,
  auditMetaBudget,
  reviewMetaBudget,
  revokeMetaBudget,
} from "./meta-advertising-budget";
export {
  createPausedMetaCampaign,
  metaCampaignHistory,
  metaCampaignStatus,
  previewMetaCampaign,
  reconcileMetaCampaign,
} from "./meta-advertising-campaign";
export {
  installMetaPixel,
  metaConversionHistory,
  metaConversionStatus,
  metaPixelStatus,
  revokeMetaPixel,
  submitMetaConversion,
} from "./meta-advertising-conversions";
export {
  disconnectMetaAccount,
  listLinkedMetaAccounts,
} from "./meta-advertising-grants";
export {
  metaAdCreatives,
  metaAdInventory,
  metaAdPixels,
  metaAdSets,
  metaAdsReport,
  metaCampaignInventory,
} from "./meta-advertising-reports";
