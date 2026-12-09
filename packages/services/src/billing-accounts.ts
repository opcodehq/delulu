import { ForbiddenError, NotFoundError } from "@delulu/contracts";
import { type AuthContext, BillingAccountId, makeId } from "@delulu/core";
import type { BillingAccountView } from "@delulu/core/domain/billing-account";
import { Context, Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { requireFirstPartySession } from "./first-party-session";
import { accountSubscriptionActive } from "./workspace-billing";

export const provisionAgencyBillingAccount = Effect.fn(
  "provisionAgencyBillingAccount"
)(function* (sql: SqlClient.SqlClient, agencyId: string, ownerUserId: string) {
  const id = makeId(BillingAccountId);
  yield* sql`INSERT INTO billing_accounts (id, kind, agency_id) VALUES (${id}, 'agency', ${agencyId})`.pipe(
    Effect.orDie
  );
  yield* sql`INSERT INTO billing_account_members (billing_account_id, user_id, role) VALUES (${id}, ${ownerUserId}, 'owner')`.pipe(
    Effect.orDie
  );
});

export class BillingAccountService extends Context.Service<
  BillingAccountService,
  {
    readonly getPersonal: (
      auth: AuthContext
    ) => Effect.Effect<BillingAccountView, ForbiddenError | NotFoundError>;
    readonly getAgency: (
      auth: AuthContext,
      agencyId: string
    ) => Effect.Effect<BillingAccountView, ForbiddenError | NotFoundError>;
  }
>()("@delulu/services/BillingAccountService") {
  static readonly layer = Layer.effect(
    BillingAccountService,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const getPersonal = Effect.fn("BillingAccountService.getPersonal")(
        function* (auth: AuthContext) {
          yield* requireFirstPartySession(auth);
          const rows =
            yield* sql<BillingAccountView>`SELECT a.id, a.kind, a.agency_id, a.owner_user_id, 'owner' AS role,
        'unfunded' AS status
        FROM billing_accounts a WHERE a.kind = 'personal' AND a.owner_user_id = ${auth.userId}`.pipe(
              Effect.orDie
            );
          if (!rows[0]) {
            return yield* new NotFoundError({
              resource: "billing_account",
              message: "Personal billing account not found",
            });
          }
          const active = yield* accountSubscriptionActive(rows[0].id).pipe(
            Effect.provideService(SqlClient.SqlClient, sql)
          );
          return {
            ...rows[0],
            status: active ? ("active" as const) : ("unfunded" as const),
          };
        }
      );
      const getAgency = Effect.fn("BillingAccountService.getAgency")(function* (
        auth: AuthContext,
        agencyId: string
      ) {
        yield* requireFirstPartySession(auth);
        const rows =
          yield* sql<BillingAccountView>`SELECT a.id, a.kind, a.agency_id, a.owner_user_id, m.role, 'unfunded' AS status
        FROM billing_accounts a JOIN billing_account_members m ON m.billing_account_id = a.id
        WHERE a.kind = 'agency' AND a.agency_id = ${agencyId} AND m.user_id = ${auth.userId}`.pipe(
            Effect.orDie
          );
        if (!rows[0]) {
          return yield* new ForbiddenError({
            message: "You do not have financial authority for this agency",
          });
        }
        const active = yield* accountSubscriptionActive(rows[0].id).pipe(
          Effect.provideService(SqlClient.SqlClient, sql)
        );
        return {
          ...rows[0],
          status: active ? ("active" as const) : ("unfunded" as const),
        };
      });
      return BillingAccountService.of({ getPersonal, getAgency });
    })
  );
}
