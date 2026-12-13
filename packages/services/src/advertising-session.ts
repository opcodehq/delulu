import { type AuthContext, TokenCipher } from "@delulu/core";
import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { sha256Hex } from "./crypto";
import { WorkspaceAccessService } from "./workspace-access";
export interface AdvertisingSession {
  auth: AuthContext;
  workspaceId: string;
}
export const digest = (value: string) => Effect.promise(() => sha256Hex(value));
export function advertisingSession<E>(
  fail: (reason: "invalid" | "denied" | "unavailable") => E
) {
  const seal = Effect.fnUntraced(function* (value: unknown) {
    const encrypted = yield* (yield* TokenCipher)
      .encrypt(JSON.stringify(value))
      .pipe(Effect.mapError(() => fail("unavailable")));
    return encrypted.cipherVersion + "." + encrypted.ciphertext;
  });
  const unseal = Effect.fnUntraced(function* (envelope: string) {
    if (!envelope.startsWith("v1.") || envelope.length > 32_768) {
      return yield* Effect.fail(fail("invalid"));
    }
    const ciphertext = envelope.slice(3);
    const canonical = yield* Effect.try({
      try: () => btoa(atob(ciphertext)),
      catch: () => fail("invalid"),
    });
    if (canonical !== ciphertext) {
      return yield* Effect.fail(fail("invalid"));
    }
    const raw = yield* (yield* TokenCipher)
      .decrypt({ ciphertext, cipherVersion: "v1" })
      .pipe(Effect.mapError(() => fail("invalid")));
    return yield* Effect.try({
      try: () => JSON.parse(raw) as unknown,
      catch: () => fail("invalid"),
    });
  });

  const authorize = Effect.fnUntraced(function* (
    { auth, workspaceId }: AdvertisingSession,
    lock = false
  ) {
    if (auth.credential !== "session") {
      return yield* Effect.fail(fail("denied"));
    }
    if (lock) {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`SELECT w.id FROM workspaces w JOIN workspace_members m ON m.workspace_id=w.id
      WHERE w.id=${workspaceId} AND m.user_id=${auth.userId} FOR SHARE OF w,m`;
      yield* sql`SELECT a.id FROM agency_customer_access a JOIN workspaces w ON w.agency_id=a.agency_id
      WHERE w.id=${workspaceId} AND a.user_id=${auth.userId} AND a.revoked_at IS NULL FOR SHARE OF a`;
      yield* sql`SELECT s.access_id FROM agency_customer_access_workspaces s JOIN agency_customer_access a ON a.id=s.access_id
      WHERE s.workspace_id=${workspaceId} AND a.user_id=${auth.userId} FOR SHARE OF s`;
    }
    const access = yield* (yield* WorkspaceAccessService).require({
      auth,
      workspaceId,
      scope: "accounts:write",
    });
    if (access.role !== "owner" && access.role !== "admin") {
      return yield* Effect.fail(fail("denied"));
    }
  });

  const cursorSchema = Schema.Struct({
    key: Schema.String,
    after: Schema.NonEmptyString,
  });
  const readCursor = Effect.fnUntraced(function* (
    key: string,
    cursor?: string
  ) {
    if (cursor === undefined) {
      return;
    }
    const value = yield* unseal(cursor);
    if (!Schema.is(cursorSchema)(value) || value.key !== key) {
      return yield* Effect.fail(fail("invalid"));
    }
    return value.after;
  });
  return { seal, unseal, authorize, readCursor };
}
