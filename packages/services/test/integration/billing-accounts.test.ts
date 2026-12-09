import type { AuthContext } from "@delulu/core";
import { makePostgresTypes } from "@delulu/db/postgres-types";
import { PgClient } from "@effect/sql-pg";
import { Effect, String as EffectString, Layer, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { describe, expect, it } from "vitest";
import { AgencyService } from "../../src/agency";
import { BillingAccountService } from "../../src/billing-accounts";
import { IdentityService } from "../../src/identity";
import { provisionPaidSubscription } from "./paid-subscription";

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
  BillingAccountService.layer,
  IdentityService.layer
).pipe(Layer.provideMerge(Pg));
const session = (userId: AuthContext["userId"]): AuthContext => ({
  userId,
  credential: "session",
  scopes: "full",
});

describe("billing account ownership foundation", () => {
  it("separates two agencies and the owner's personal account without moving personal charges", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const identity = yield* IdentityService;
        const agencies = yield* AgencyService;
        const accounts = yield* BillingAccountService;
        const sql = yield* SqlClient.SqlClient;
        const owner = yield* identity.resolve({
          sub: `account_owner_${crypto.randomUUID()}`,
        });
        const auth = session(owner.user.id);
        const first = yield* agencies.create(auth, { name: "Account One" });
        const second = yield* agencies.create(auth, { name: "Account Two" });
        const personalBefore = yield* accounts.getPersonal(auth);
        yield* provisionPaidSubscription(owner.user.id);
        const personal = yield* accounts.getPersonal(auth);
        const agencyOne = yield* accounts.getAgency(auth, first.id);
        const agencyTwo = yield* accounts.getAgency(auth, second.id);
        const workspace = yield* sql<{
          billingAccountId: string;
          billingOwnerUserId: string;
        }>`SELECT billing_account_id, billing_owner_user_id FROM workspaces WHERE id = ${owner.personalWorkspace!.id}`;
        const subscription = yield* sql<{
          billingOwnerUserId: string;
        }>`SELECT billing_owner_user_id FROM subscriptions WHERE billing_owner_user_id = ${owner.user.id}`;
        return {
          owner,
          personalBefore,
          personal,
          agencyOne,
          agencyTwo,
          workspace,
          subscription,
        };
      }).pipe(Effect.provide(App))
    );
    expect(result.personalBefore.status).toBe("unfunded");
    expect(result.personal.status).toBe("active");
    expect(result.agencyOne.status).toBe("unfunded");
    expect(result.agencyTwo.status).toBe("unfunded");
    expect(
      new Set([result.personal.id, result.agencyOne.id, result.agencyTwo.id])
        .size
    ).toBe(3);
    expect(result.workspace[0]).toEqual({
      billingAccountId: result.personal.id,
      billingOwnerUserId: result.owner.user.id,
    });
    expect(result.subscription).toEqual([
      { billingOwnerUserId: result.owner.user.id },
    ]);
  });

  it("requires explicit financial membership, independently of brand administration", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const identity = yield* IdentityService;
        const agencies = yield* AgencyService;
        const accounts = yield* BillingAccountService;
        const sql = yield* SqlClient.SqlClient;
        const owner = yield* identity.resolve({
          sub: `account_authority_${crypto.randomUUID()}`,
        });
        const outsider = yield* identity.resolve({
          sub: `account_other_${crypto.randomUUID()}`,
        });
        const agency = yield* agencies.create(session(owner.user.id), {
          name: "Financial Studio",
        });
        const account = yield* accounts.getAgency(
          session(owner.user.id),
          agency.id
        );
        yield* sql`INSERT INTO agency_members (id, agency_id, user_id, role) VALUES (${`agency_member_${crypto.randomUUID()}`}, ${agency.id}, ${outsider.user.id}, 'admin')`;
        const brand = yield* agencies.patchBrand(
          session(outsider.user.id),
          agency.id,
          {
            expectedRevision: 1,
            displayName: "Admin Brand",
            accentColor: "#123456",
          }
        );
        const brandAdminDenied = yield* accounts
          .getAgency(session(outsider.user.id), agency.id)
          .pipe(Effect.flip);
        yield* sql`INSERT INTO billing_account_members (billing_account_id, user_id, role) VALUES (${account.id}, ${outsider.user.id}, 'admin')`;
        const financial = yield* accounts.getAgency(
          session(outsider.user.id),
          agency.id
        );
        yield* sql`DELETE FROM billing_account_members WHERE billing_account_id = ${account.id} AND user_id = ${outsider.user.id}`;
        const revoked = yield* accounts
          .getAgency(session(outsider.user.id), agency.id)
          .pipe(Effect.flip);
        const delegated = yield* accounts
          .getAgency(
            { ...session(owner.user.id), credential: "oauth" },
            agency.id
          )
          .pipe(Effect.flip);
        return { brand, brandAdminDenied, financial, revoked, delegated };
      }).pipe(Effect.provide(App))
    );
    expect(result.brand.revision).toBe(2);
    expect(result.brandAdminDenied._tag).toBe("ForbiddenError");
    expect(result.financial.role).toBe("admin");
    expect(result.revoked._tag).toBe("ForbiddenError");
    expect(result.delegated._tag).toBe("ForbiddenError");
  });

  it("supports legacy workspace inserts and payer changes while rejecting agency attachments", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const identity = yield* IdentityService;
        const agencies = yield* AgencyService;
        const accounts = yield* BillingAccountService;
        const sql = yield* SqlClient.SqlClient;
        const first = yield* identity.resolve({
          sub: `account_compat_one_${crypto.randomUUID()}`,
        });
        const second = yield* identity.resolve({
          sub: `account_compat_two_${crypto.randomUUID()}`,
        });
        const id = `workspace_${crypto.randomUUID()}`;
        yield* sql`INSERT INTO workspaces(id, name, billing_owner_user_id) VALUES (${id}, 'Legacy writer', ${first.user.id})`;
        const before = yield* sql<{
          billingAccountId: string;
        }>`SELECT billing_account_id FROM workspaces WHERE id = ${id}`;
        const firstAccount = yield* accounts.getPersonal(
          session(first.user.id)
        );
        yield* sql`UPDATE workspaces SET billing_owner_user_id = ${second.user.id} WHERE id = ${id}`;
        const after = yield* sql<{
          billingAccountId: string;
        }>`SELECT billing_account_id FROM workspaces WHERE id = ${id}`;
        const secondAccount = yield* accounts.getPersonal(
          session(second.user.id)
        );
        const agency = yield* agencies.create(session(first.user.id), {
          name: "Unfunded Studio",
        });
        const agencyAccount = yield* accounts.getAgency(
          session(first.user.id),
          agency.id
        );
        const attach =
          yield* sql`UPDATE workspaces SET billing_account_id = ${agencyAccount.id} WHERE id = ${id}`.pipe(
            Effect.result
          );
        return { before, firstAccount, after, secondAccount, attach };
      }).pipe(Effect.provide(App))
    );
    expect(result.before[0]!.billingAccountId).toBe(result.firstAccount.id);
    expect(result.after[0]!.billingAccountId).toBe(result.secondAccount.id);
    expect(result.attach._tag).toBe("Failure");
  });
});
