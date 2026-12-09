import { type AuthContext, MemberId, makeId, WorkspaceId } from "@delulu/core";
import { makePostgresTypes } from "@delulu/db/postgres-types";
import { PgClient } from "@effect/sql-pg";
import { Effect, String as EffectString, Layer, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { describe, expect, it } from "vitest";
import { AgencyService } from "../../src/agency";
import { BrandService } from "../../src/brands";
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
const App = Layer.mergeAll(
  AgencyService.layer,
  BrandService.layer,
  IdentityService.layer
).pipe(Layer.provideMerge(Pg));
const session = (userId: AuthContext["userId"]): AuthContext => ({
  userId,
  credential: "session",
  scopes: "full",
});

describe("central-host runtime brand isolation", () => {
  it("publishes only approved fields and independently revokes two public brands", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const identities = yield* IdentityService;
        const agencies = yield* AgencyService;
        const brands = yield* BrandService;
        const user = yield* identities.resolve({
          sub: `brand_public_${crypto.randomUUID()}`,
        });
        const auth = session(user.user.id);
        const first = yield* agencies.create(auth, { name: "North Studio" });
        const second = yield* agencies.create(auth, { name: "South Studio" });
        const unpublished = yield* brands
          .public(first.brand.publicSlug!)
          .pipe(Effect.flip);
        const north = yield* agencies.patchBrand(auth, first.id, {
          expectedRevision: 1,
          displayName: "North Publishing",
          accentColor: "#123456",
          published: true,
          logoUrl: "https://assets.example.com/north.png",
          supportUrl: "https://support.example.com",
        });
        yield* agencies.patchBrand(auth, second.id, {
          expectedRevision: 1,
          displayName: "South Publishing",
          accentColor: "#abcdef",
          published: true,
        });
        const reads = yield* Effect.all(
          [
            brands.public(north.publicSlug!),
            brands.public(second.brand.publicSlug!),
          ],
          { concurrency: "unbounded" }
        );
        const preserved = yield* agencies.patchBrand(auth, first.id, {
          expectedRevision: 2,
          displayName: "North revised",
          accentColor: "#234567",
        });
        yield* agencies.patchBrand(auth, first.id, {
          expectedRevision: 3,
          displayName: "North revised",
          accentColor: "#234567",
          published: false,
        });
        const revoked = yield* brands
          .public(north.publicSlug!)
          .pipe(Effect.flip);
        const unaffected = yield* brands.public(second.brand.publicSlug!);
        return { unpublished, reads, preserved, revoked, unaffected };
      }).pipe(Effect.provide(App))
    );
    expect(result.unpublished._tag).toBe("NotFoundError");
    expect(result.reads.map((item) => item.displayName)).toEqual([
      "North Publishing",
      "South Publishing",
    ]);
    expect(result.reads[0]!.id).not.toBe(result.reads[1]!.id);
    expect(Object.keys(result.reads[0]!).sort()).toEqual([
      "accentColor",
      "darkLogoUrl",
      "displayName",
      "id",
      "logoUrl",
      "privacyUrl",
      "publicSlug",
      "revision",
      "supportUrl",
      "termsUrl",
    ]);
    expect(result.preserved).toMatchObject({
      published: true,
      logoUrl: "https://assets.example.com/north.png",
      supportUrl: "https://support.example.com",
      revision: 3,
    });
    expect(result.revoked._tag).toBe("NotFoundError");
    expect(result.unaffected.displayName).toBe("South Publishing");
  });

  it("resolves only from live customer membership, including revoked managed Approvers", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const identities = yield* IdentityService;
        const agencies = yield* AgencyService;
        const brands = yield* BrandService;
        const sql = yield* SqlClient.SqlClient;
        const owner = yield* identities.resolve({
          sub: `brand_agency_${crypto.randomUUID()}`,
        });
        const client = yield* identities.resolve({
          sub: `brand_client_${crypto.randomUUID()}`,
        });
        const agency = yield* agencies.create(session(owner.user.id), {
          name: "Customer Brand",
        });
        yield* agencies.patchBrand(session(owner.user.id), agency.id, {
          expectedRevision: 1,
          displayName: "Customer Brand",
          accentColor: "#123456",
          published: true,
        });
        const account = yield* sql<{
          id: string;
        }>`SELECT id FROM billing_accounts WHERE agency_id = ${agency.id}`;
        const workspaceId = makeId(WorkspaceId);
        yield* sql`INSERT INTO workspaces (id, name, is_personal, billing_owner_user_id, billing_account_id, agency_id) VALUES (${workspaceId}, 'Customer', false, NULL, ${account[0]!.id}, ${agency.id})`;
        const administratorWithoutCustomerAccess = yield* brands
          .forWorkspace(session(owner.user.id), workspaceId)
          .pipe(Effect.flip);
        const grantId = `grant_${crypto.randomUUID()}`;
        yield* sql`INSERT INTO agency_customer_access (id, agency_id, user_id, role, scope, created_by_user_id) VALUES (${grantId}, ${agency.id}, ${client.user.id}, 'approver', 'all', ${owner.user.id})`;
        yield* sql`INSERT INTO workspace_members (id, workspace_id, user_id, role, agency_managed) VALUES (${makeId(MemberId)}, ${workspaceId}, ${client.user.id}, 'approver', true)`;
        const clientBrand = yield* brands.forWorkspace(
          session(client.user.id),
          workspaceId
        );
        yield* sql`UPDATE agency_customer_access SET revoked_at = now() WHERE id = ${grantId}`;
        const revoked = yield* brands
          .forWorkspace(session(client.user.id), workspaceId)
          .pipe(Effect.flip);
        const retained =
          yield* sql`SELECT id FROM workspace_members WHERE workspace_id = ${workspaceId} AND user_id = ${client.user.id}`;
        return {
          administratorWithoutCustomerAccess,
          clientBrand,
          revoked,
          retained,
        };
      }).pipe(Effect.provide(App))
    );
    expect(result.administratorWithoutCustomerAccess._tag).toBe(
      "ForbiddenError"
    );
    expect(result.clientBrand?.displayName).toBe("Customer Brand");
    expect(result.revoked._tag).toBe("ForbiddenError");
    expect(result.retained).toHaveLength(1);
  });

  it("keeps the personal default and rejects delegated or workspace-bound brand reads", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const identities = yield* IdentityService;
        const brands = yield* BrandService;
        const user = yield* identities.resolve({
          sub: `brand_default_${crypto.randomUUID()}`,
        });
        const auth = session(user.user.id);
        const personal = yield* brands.forWorkspace(
          auth,
          user.personalWorkspace!.id
        );
        const delegated = yield* brands
          .forWorkspace(
            { ...auth, credential: "oauth" },
            user.personalWorkspace!.id
          )
          .pipe(Effect.flip);
        const bound = yield* brands
          .forWorkspace(
            { ...auth, boundWorkspaceId: user.personalWorkspace!.id },
            user.personalWorkspace!.id
          )
          .pipe(Effect.flip);
        return { personal, delegated, bound };
      }).pipe(Effect.provide(App))
    );
    expect(result.personal).toBeNull();
    expect(result.delegated._tag).toBe("ForbiddenError");
    expect(result.bound._tag).toBe("ForbiddenError");
  });

  it("rejects unsafe asset and legal links before committing the revision", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const identities = yield* IdentityService;
        const agencies = yield* AgencyService;
        const user = yield* identities.resolve({
          sub: `brand_invalid_${crypto.randomUUID()}`,
        });
        const auth = session(user.user.id);
        const agency = yield* agencies.create(auth, {
          name: "Validated Brand",
        });
        const invalid = yield* agencies
          .patchBrand(auth, agency.id, {
            expectedRevision: 1,
            displayName: "Validated Brand",
            accentColor: "#123456",
            published: true,
            logoUrl: "https://user:password@assets.example.com/logo.png",
          })
          .pipe(Effect.flip);
        const read = yield* agencies.getBrand(auth, agency.id);
        return { invalid, read };
      }).pipe(Effect.provide(App))
    );
    expect(result.invalid._tag).toBe("ValidationError");
    expect(result.read).toMatchObject({
      revision: 1,
      published: false,
      logoUrl: null,
    });
  });
});
