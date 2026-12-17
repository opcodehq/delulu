import { Clock, Effect, Redacted, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { type AdvertisingSession, digest } from "./advertising-session";
import { randomTokenBase64Url, timingSafeEqual } from "./crypto";
import { googleAdsFailure } from "./google-ads";
import { googleAdsConsent, issueGoogleAdsToken } from "./google-ads-oauth";
import {
  type AttemptRow,
  attemptBinding,
  authorize,
  type GoogleAdsAttempt,
  loadAttempt,
  type Revision,
  readApp,
  readTokens,
  requirePhase,
  seal,
  sealTokens,
  unseal,
} from "./google-ads-store";

export const startGoogleAds = Effect.fnUntraced(function* (
  input: AdvertisingSession,
  measurement = false
) {
  const sql = yield* SqlClient.SqlClient;
  yield* authorize(input);
  const [row] =
    yield* sql<Revision>`SELECT workspace_id,revision_id,encrypted_app FROM google_ad_apps WHERE workspace_id=${input.workspaceId}`;
  if (!row) {
    return yield* googleAdsFailure("denied");
  }
  const app = yield* readApp(row);
  const consent = yield* googleAdsConsent(app, measurement);
  const attemptId = crypto.randomUUID();
  const proof = randomTokenBase64Url();
  const proofHash = yield* digest(proof);
  const stateHash = yield* digest(consent.state);
  const binding = attemptBinding({
    ...row,
    id: attemptId,
    userId: input.auth.userId,
    stateHash,
  });
  const encrypted = yield* seal({
    binding,
    measurement,
    verifier: Redacted.value(consent.verifier),
  });
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* authorize(input, true);
      const [saved] = yield* sql<{
        expiresAt: Date;
      }>`INSERT INTO google_ad_attempts (id,workspace_id,user_id,revision_id,state_hash,proof_hash,encrypted_payload)
 SELECT ${attemptId},workspace_id,${input.auth.userId},revision_id,${stateHash},${proofHash},${encrypted}
 FROM google_ad_apps WHERE workspace_id=${input.workspaceId} AND revision_id=${row.revisionId} AND encrypted_app=${row.encryptedApp} FOR SHARE RETURNING expires_at`;
      if (!saved) {
        return yield* googleAdsFailure("conflict");
      }
      return {
        attemptId,
        proof,
        url: consent.authorizationUrl,
        expiresAt: saved.expiresAt.toISOString(),
      };
    })
  );
});

const status = Effect.fnUntraced(function* (row: AttemptRow) {
  if (row.phase === "completed") {
    if (!(row.customerId && row.grantId)) {
      return yield* googleAdsFailure("invalid");
    }
    return {
      phase: "completed",
      receipt: {
        customerId: row.customerId,
        loginCustomerId: row.loginCustomerId,
        grantId: row.grantId,
      },
    } as const;
  }
  return { phase: row.phase } as const;
});
export const googleAdsStatus = Effect.fnUntraced(function* (
  input: GoogleAdsAttempt
) {
  return yield* status(yield* loadAttempt(input));
});
export const cancelGoogleAds = Effect.fnUntraced(function* (
  input: GoogleAdsAttempt
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const row = yield* loadAttempt(input, true);
      if (row.phase === "completed") {
        return yield* googleAdsFailure("conflict");
      }
      yield* sql`UPDATE google_ad_attempts SET phase='cancelled',encrypted_payload=NULL WHERE id=${row.id}`;
      return { phase: "cancelled" } as const;
    })
  );
});

const codeSchema = Schema.String.check(Schema.isPattern(/^[!-~]{1,4096}$/));
export const acceptGoogleAdsCode = Effect.fnUntraced(function* (
  input: GoogleAdsAttempt,
  state: string,
  code: string
) {
  const sql = yield* SqlClient.SqlClient;
  if (!state || state.length > 128 || !Schema.is(codeSchema)(code)) {
    return yield* googleAdsFailure("invalid");
  }
  const stateHash = yield* digest(state);
  // Commit the single-use claim before contacting Google. A lost response
  // cannot safely be recovered by exchanging the same code again.
  const claim = yield* sql.withTransaction(
    Effect.gen(function* () {
      const row = yield* loadAttempt(input, true);
      if (!timingSafeEqual(stateHash, row.stateHash)) {
        return yield* googleAdsFailure("denied");
      }
      if (row.phase !== "pending") {
        return { claimed: false as const, row };
      }
      const app = yield* readApp(row);
      const data = yield* unseal(row.encryptedPayload ?? "");
      const binding = attemptBinding(row);
      const pending = Schema.Struct({
        binding: Schema.Literal(binding),
        measurement: Schema.optional(Schema.Boolean),
        verifier: Schema.NonEmptyString,
      });
      if (!Schema.is(pending)(data)) {
        return yield* googleAdsFailure("invalid");
      }
      const changed =
        yield* sql`UPDATE google_ad_attempts SET phase='issuing',claimed_at=clock_timestamp(),encrypted_payload=NULL WHERE id=${row.id} AND expires_at>clock_timestamp() RETURNING id`;
      if (!changed.length) {
        return yield* googleAdsFailure("expired");
      }
      return {
        claimed: true as const,
        app,
        row: { ...row, encryptedPayload: null },
        measurement: data.measurement === true,
        verifier: Redacted.make(data.verifier),
        binding,
      };
    })
  );
  if (!claim.claimed) {
    return yield* status(claim.row);
  }
  const result = yield* issueGoogleAdsToken(claim.app, {
    code,
    measurement: claim.measurement,
    verifier: claim.verifier,
  }).pipe(Effect.result);
  if (result._tag === "Failure") {
    const denied = result.failure.reason === "denied";
    yield* sql`UPDATE google_ad_attempts SET phase=${denied ? "cancelled" : "uncertain"} WHERE id=${claim.row.id} AND phase='issuing'`;
    return yield* googleAdsFailure(denied ? "denied" : "uncertain");
  }
  const encrypted = yield* sealTokens(claim.binding, result.success);
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const current = yield* loadAttempt(input, true);
      yield* requirePhase(current, "issuing", claim.row);
      const deadline = new Date(result.success.accessExpiresAt);
      const changed =
        yield* sql`UPDATE google_ad_attempts SET phase='selecting',encrypted_payload=${encrypted},expires_at=LEAST(expires_at,${deadline})
 WHERE id=${current.id} AND expires_at>clock_timestamp() AND ${deadline}::timestamptz>clock_timestamp() RETURNING id`;
      if (!changed.length) {
        return yield* googleAdsFailure("expired");
      }
      return { phase: "selecting" } as const;
    })
  );
});

export const selectingGoogleAds = Effect.fnUntraced(function* (
  input: GoogleAdsAttempt
) {
  const row = yield* loadAttempt(input);
  yield* requirePhase(row, "selecting");
  const app = yield* readApp(row);
  const tokens = yield* readTokens(row.encryptedPayload, attemptBinding(row));
  if (tokens.accessExpiresAt <= (yield* Clock.currentTimeMillis)) {
    return yield* googleAdsFailure("expired");
  }
  return {
    row,
    tokens,
    credentials: {
      developerToken: app.developerToken,
      accessToken: tokens.accessToken,
    },
  };
});
