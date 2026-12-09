import { type AuthContext, makeId, WorkspaceId } from "@delulu/core";
import { makePostgresTypes } from "@delulu/db/postgres-types";
import { PgClient } from "@effect/sql-pg";
import { Effect, String as EffectString, Layer, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { expect, it } from "vitest";
import { AgencyService } from "../../src/agency";
import { IdentityService } from "../../src/identity";
import {
  accountSubscriptionActive,
  requireBillingAccountAuthority,
  resolveBillingAccount,
  workspaceSubscriptionActive,
} from "../../src/workspace-billing";

const Pg = PgClient.layer({
  types: makePostgresTypes(),
  url: Redacted.make(
    process.env.DATABASE_URL ?? "postgres://delulu:delulu@localhost:5432/delulu"
  ),
  transformQueryNames: EffectString.camelToSnake,
  transformResultNames: EffectString.snakeToCamel,
});
const App = Layer.mergeAll(AgencyService.layer, IdentityService.layer).pipe(
  Layer.provideMerge(Pg)
);
const session = (userId: AuthContext["userId"]): AuthContext => ({
  userId,
  credential: "session",
  scopes: "full",
});

it("resolves real account ownership and rejects mixed financial records across personal and agency accounts", async () => {
  const result = await Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const identity = yield* IdentityService;
      const agencies = yield* AgencyService;
      const owner = yield* identity.resolve({
        sub: `funding_owner_${crypto.randomUUID()}`,
      });
      const auth = session(owner.user.id);
      const first = yield* agencies.create(auth, {
        name: "First funded studio",
      });
      const second = yield* agencies.create(auth, {
        name: "Second funded studio",
      });
      const accounts = yield* sql<{
        id: string;
        agencyId: string;
      }>`SELECT id, agency_id FROM billing_accounts WHERE agency_id IN (${first.id}, ${second.id})`;
      const firstAccountId = accounts.find(
        (row) => row.agencyId === first.id
      )!.id;
      const secondAccountId = accounts.find(
        (row) => row.agencyId === second.id
      )!.id;
      const workspaceId = makeId(WorkspaceId);
      yield* sql`INSERT INTO workspaces (id, name, billing_owner_user_id, billing_account_id, agency_id, is_personal) VALUES (${workspaceId}, 'Funded customer', NULL, ${firstAccountId}, ${first.id}, false)`;
      const personal = yield* resolveBillingAccount({
        ownerUserId: owner.user.id,
      });
      const agency = yield* resolveBillingAccount({ workspaceId });
      yield* sql`INSERT INTO subscriptions (id, billing_owner_user_id, plan, status) VALUES (${crypto.randomUUID()}, ${owner.user.id}, 'VIBE', 'active')`;
      const remoteSubscriptionId = crypto.randomUUID();
      yield* sql`INSERT INTO subscriptions (id, billing_account_id, billing_owner_user_id, provider_subscription_id, plan, status) VALUES (${crypto.randomUUID()}, ${firstAccountId}, NULL, ${remoteSubscriptionId}, 'VIBE', 'active')`;
      const active = yield* workspaceSubscriptionActive(workspaceId);
      const otherActive = yield* accountSubscriptionActive(secondAccountId);
      const mixed =
        yield* sql`INSERT INTO transactions (id, billing_account_id, billing_owner_user_id, provider_transaction_id, amount_minor, currency, status) VALUES (${crypto.randomUUID()}, ${firstAccountId}, ${owner.user.id}, ${crypto.randomUUID()}, 1, 'USD', 'succeeded')`.pipe(
          Effect.result
        );
      const foreignReservation =
        yield* sql`INSERT INTO quota_reservations (id, billing_account_id, workspace_id, resource, amount, idempotency_key, expires_at) VALUES (${crypto.randomUUID()}, ${secondAccountId}, ${workspaceId}, 'monthlyPosts', 1, ${crypto.randomUUID()}, now() + interval '5 minutes')`.pipe(
          Effect.result
        );
      yield* sql`INSERT INTO cancellation_requests (id, billing_account_id, provider_subscription_id, status, reason, reference_hash, reference_expires_at) VALUES (${crypto.randomUUID()}, ${firstAccountId}, ${remoteSubscriptionId}, 'effective', 'unused', ${crypto.randomUUID()}, now() + interval '1 day')`;
      const cancelled = yield* workspaceSubscriptionActive(workspaceId);
      const personalActive = yield* accountSubscriptionActive(
        personal.accountId
      );
      yield* sql`DELETE FROM agency_members WHERE agency_id = ${first.id}`;
      const financial = yield* requireBillingAccountAuthority(
        auth,
        firstAccountId
      );
      yield* sql`DELETE FROM billing_account_members WHERE billing_account_id = ${firstAccountId}`;
      const revoked = yield* requireBillingAccountAuthority(
        auth,
        firstAccountId
      ).pipe(Effect.flip);
      return {
        personal,
        agency,
        active,
        otherActive,
        mixed,
        foreignReservation,
        cancelled,
        personalActive,
        financial,
        revoked,
      };
    }).pipe(Effect.provide(App))
  );
  expect(result.personal.kind).toBe("personal");
  expect(result.agency.kind).toBe("agency");
  expect(result.agency.ownerUserId).toBeNull();
  expect(result.active).toBe(true);
  expect(result.otherActive).toBe(false);
  expect(result.mixed._tag).toBe("Failure");
  expect(result.foreignReservation._tag).toBe("Failure");
  expect(result.cancelled).toBe(false);
  expect(result.personalActive).toBe(true);
  expect(result.financial.accountId).toBe(result.agency.accountId);
  expect(result.revoked._tag).toBe("ForbiddenError");
});
