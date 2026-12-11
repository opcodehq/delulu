import type { AuthContext } from "@delulu/core";
import { makePostgresTypes } from "@delulu/db/postgres-types";
import { PgClient } from "@effect/sql-pg";
import { Effect, String as EffectString, Layer, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { describe, expect, it } from "vitest";
import { AgencyService } from "../../src/agency";
import { IdentityService } from "../../src/identity";

const Pg = PgClient.layer({
  types: makePostgresTypes(),
  url: Redacted.make(
    process.env.DATABASE_URL ?? "postgres://delulu:delulu@localhost:5432/delulu"
  ),
  transformQueryNames: EffectString.camelToSnake,
  transformResultNames: EffectString.snakeToCamel,
  transformJson: true,
});
const App = Layer.mergeAll(AgencyService.layer, IdentityService.layer).pipe(
  Layer.provideMerge(Pg)
);
const session = (userId: AuthContext["userId"]): AuthContext => ({
  userId,
  credential: "session",
  scopes: "full",
});

describe("agency branding isolation", () => {
  it("creates explicit ownership, isolates unrelated users, and preserves personal workspaces", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const identity = yield* IdentityService;
        const agency = yield* AgencyService;
        const sql = yield* SqlClient.SqlClient;
        const owner = yield* identity.resolve({
          sub: `agency_owner_${crypto.randomUUID()}`,
        });
        const stranger = yield* identity.resolve({
          sub: `agency_stranger_${crypto.randomUUID()}`,
        });
        const auth = session(owner.user.id);
        const first = yield* agency.create(auth, { name: "North Studio" });
        const second = yield* agency.create(auth, { name: "South Studio" });
        const own = yield* agency.list(auth);
        const other = yield* agency.list(session(stranger.user.id));
        const denied = yield* agency
          .getBrand(session(stranger.user.id), first.id)
          .pipe(Effect.flip);
        const memberships = yield* sql<{
          role: string;
        }>`SELECT role FROM agency_members WHERE agency_id = ${first.id} AND user_id = ${owner.user.id}`;
        const personal = yield* sql<{
          id: string;
        }>`SELECT id FROM workspaces WHERE id = ${owner.personalWorkspace!.id} AND is_personal = TRUE`;
        return { first, second, own, other, denied, memberships, personal };
      }).pipe(Effect.provide(App))
    );
    expect(result.own.data.map((item) => item.id)).toEqual(
      expect.arrayContaining([result.first.id, result.second.id])
    );
    expect(result.other.data).toEqual([]);
    expect(result.denied._tag).toBe("ForbiddenError");
    expect(result.memberships).toEqual([{ role: "owner" }]);
    expect(result.personal).toHaveLength(1);
    expect(result.first.brand.displayName).toBe("North Studio");
  });

  it("deduplicates concurrent creation retries and rejects changed retry payloads", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const identity = yield* IdentityService;
        const agency = yield* AgencyService;
        const owner = yield* identity.resolve({
          sub: `agency_retry_${crypto.randomUUID()}`,
        });
        const auth = session(owner.user.id);
        const idempotencyKey = crypto.randomUUID();
        const created = yield* Effect.all(
          [
            agency.create(auth, { name: "Retry Studio", idempotencyKey }),
            agency.create(auth, { name: "Retry Studio", idempotencyKey }),
          ],
          { concurrency: "unbounded" }
        );
        const changed = yield* agency
          .create(auth, { name: "Different Studio", idempotencyKey })
          .pipe(Effect.flip);
        const listed = yield* agency.list(auth);
        return { created, changed, listed };
      }).pipe(Effect.provide(App))
    );
    expect(result.created[0]!.id).toBe(result.created[1]!.id);
    expect(result.listed.data).toHaveLength(1);
    expect(result.changed._tag).toBe("ConflictError");
  });

  it("allows only live explicit administrators and rejects delegated credentials", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const identity = yield* IdentityService;
        const agency = yield* AgencyService;
        const sql = yield* SqlClient.SqlClient;
        const owner = yield* identity.resolve({
          sub: `agency_access_${crypto.randomUUID()}`,
        });
        const auth = session(owner.user.id);
        const created = yield* agency.create(auth, { name: "Access Studio" });
        const patch = {
          expectedRevision: 1,
          displayName: "New identity",
          accentColor: "#123456",
        };
        const delegated = yield* agency
          .patchBrand({ ...auth, credential: "oauth" }, created.id, patch)
          .pipe(Effect.flip);
        const restricted = yield* agency
          .list({ ...auth, scopes: ["stats:read"] })
          .pipe(Effect.flip);
        yield* sql`UPDATE agency_members SET role = 'member' WHERE agency_id = ${created.id}`;
        const readonly = yield* agency.getBrand(auth, created.id);
        const nonAdmin = yield* agency
          .patchBrand(auth, created.id, patch)
          .pipe(Effect.flip);
        yield* sql`DELETE FROM agency_members WHERE agency_id = ${created.id}`;
        const revoked = yield* agency
          .getBrand(auth, created.id)
          .pipe(Effect.flip);
        return { delegated, restricted, readonly, nonAdmin, revoked };
      }).pipe(Effect.provide(App))
    );
    expect(result.delegated._tag).toBe("ForbiddenError");
    expect(result.restricted._tag).toBe("ForbiddenError");
    expect(result.readonly.displayName).toBe("Access Studio");
    expect(result.nonAdmin._tag).toBe("ForbiddenError");
    expect(result.revoked._tag).toBe("ForbiddenError");
  });

  it("uses compare-and-swap for concurrent edits and persists only validated public fields", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const identity = yield* IdentityService;
        const agency = yield* AgencyService;
        const owner = yield* identity.resolve({
          sub: `agency_revision_${crypto.randomUUID()}`,
        });
        const auth = session(owner.user.id);
        const created = yield* agency.create(auth, { name: "Revision Studio" });
        const invalid = yield* agency
          .patchBrand(auth, created.id, {
            expectedRevision: 1,
            displayName: " ",
            accentColor: "red",
          })
          .pipe(Effect.flip);
        const outcomes = yield* Effect.all(
          ["First", "Second"].map((displayName) =>
            agency
              .patchBrand(auth, created.id, {
                expectedRevision: 1,
                displayName,
                accentColor: "#112233",
              })
              .pipe(Effect.result)
          ),
          { concurrency: "unbounded" }
        );
        const persisted = yield* agency.getBrand(auth, created.id);
        return { invalid, outcomes, persisted };
      }).pipe(Effect.provide(App))
    );
    expect(result.invalid._tag).toBe("ValidationError");
    expect(
      result.outcomes.filter((item) => item._tag === "Success")
    ).toHaveLength(1);
    expect(
      result.outcomes.filter((item) => item._tag === "Failure")
    ).toHaveLength(1);
    expect(result.persisted.revision).toBe(2);
    expect(["First", "Second"]).toContain(result.persisted.displayName);
    expect(Object.keys(result.persisted).sort()).toEqual([
      "accentColor",
      "agencyId",
      "darkLogoUrl",
      "displayName",
      "id",
      "logoUrl",
      "privacyUrl",
      "publicSlug",
      "published",
      "revision",
      "supportEmail",
      "supportUrl",
      "termsUrl",
      "updatedAt",
    ]);
  });
});
