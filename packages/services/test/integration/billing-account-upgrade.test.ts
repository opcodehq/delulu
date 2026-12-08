import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { makeId, UserId, WorkspaceId } from "@delulu/core";
import { makePostgresTypes } from "@delulu/db/postgres-types";
import { PgClient } from "@effect/sql-pg";
import { Effect, String as EffectString, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { expect, it } from "vitest";
import { executeSqlScript } from "../../../db/src/sql-script";

const Pg = PgClient.layer({
  types: makePostgresTypes(),
  url: Redacted.make(
    process.env.DATABASE_URL ?? "postgres://delulu:delulu@localhost:5432/delulu"
  ),
  transformQueryNames: EffectString.camelToSnake,
  transformResultNames: EffectString.snakeToCamel,
});
const directory = resolve(import.meta.dirname, "../../../db/migrations");

it("upgrades financial owners created after account backfill but before their first workspace", async () => {
  const result = await Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const schema = `account_upgrade_${crypto.randomUUID().replaceAll("-", "")}`;
      return yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`CREATE SCHEMA ${sql(schema)}`;
          yield* sql`SET LOCAL search_path TO ${sql(schema)}`;
          for (const file of readdirSync(directory)
            .filter((name) => name.endsWith(".sql"))
            .sort()) {
            if (file.startsWith("0037")) {
              break;
            }
            yield* executeSqlScript(
              readFileSync(resolve(directory, file), "utf8")
            );
          }
          const userId = makeId(UserId);
          yield* sql`INSERT INTO users (id, external_id) VALUES (${userId}, ${crypto.randomUUID()})`;
          yield* sql`INSERT INTO subscriptions (id, billing_owner_user_id, plan, status) VALUES (${crypto.randomUUID()}, ${userId}, 'VIBE', 'active')`;
          yield* sql`INSERT INTO transactions (id, billing_owner_user_id, provider_transaction_id, amount_minor, currency, status) VALUES (${crypto.randomUUID()}, ${userId}, ${crypto.randomUUID()}, 999, 'USD', 'succeeded')`;
          const before = yield* sql<{
            count: string;
          }>`SELECT count(*)::text AS count FROM billing_accounts WHERE owner_user_id = ${userId}`;
          yield* executeSqlScript(
            readFileSync(resolve(directory, "0037_account_funding.sql"), "utf8")
          );
          const after = yield* sql<{
            kind: string;
            ownerUserId: string;
            subscriptionAccountId: string;
            transactionAccountId: string;
            id: string;
          }>`SELECT a.id, a.kind, a.owner_user_id, s.billing_account_id AS subscription_account_id, t.billing_account_id AS transaction_account_id
        FROM billing_accounts a JOIN subscriptions s ON s.billing_owner_user_id = a.owner_user_id JOIN transactions t ON t.billing_owner_user_id = a.owner_user_id WHERE a.owner_user_id = ${userId}`;
          const otherUserId = makeId(UserId);
          yield* sql`INSERT INTO users (id, external_id) VALUES (${otherUserId}, ${crypto.randomUUID()})`;
          const resetSubscription = yield* sql
            .withTransaction(
              sql`UPDATE subscriptions SET billing_account_id = NULL, billing_owner_user_id = ${otherUserId} WHERE billing_owner_user_id = ${userId}`
            )
            .pipe(Effect.result);
          const resetTransaction = yield* sql
            .withTransaction(
              sql`UPDATE transactions SET billing_account_id = NULL, billing_owner_user_id = ${otherUserId} WHERE billing_owner_user_id = ${userId}`
            )
            .pipe(Effect.result);
          const workspaceId = makeId(WorkspaceId);
          yield* sql`INSERT INTO workspaces (id, name, billing_owner_user_id, is_personal) VALUES (${workspaceId}, 'Upgrade workspace', ${userId}, true)`;
          const reservationId = crypto.randomUUID();
          yield* sql`INSERT INTO quota_reservations (id, workspace_id, billing_owner_user_id, resource, amount, idempotency_key, expires_at) VALUES (${reservationId}, ${workspaceId}, ${userId}, 'monthlyPosts', 1, ${crypto.randomUUID()}, now() + interval '5 minutes')`;
          const resetReservation = yield* sql
            .withTransaction(
              sql`UPDATE quota_reservations SET billing_account_id = NULL, billing_owner_user_id = ${otherUserId} WHERE id = ${reservationId}`
            )
            .pipe(Effect.result);
          yield* sql`UPDATE subscriptions SET billing_account_id = NULL WHERE billing_owner_user_id = ${userId}`;
          yield* sql`SET LOCAL search_path TO public`;
          yield* sql`DROP SCHEMA ${sql(schema)} CASCADE`;
          return {
            before,
            after,
            userId,
            resetSubscription,
            resetTransaction,
            resetReservation,
          };
        })
      );
    }).pipe(Effect.provide(Pg))
  );
  expect(result.before[0]!.count).toBe("0");
  expect(result.after).toHaveLength(1);
  expect(result.after[0]).toMatchObject({
    kind: "personal",
    ownerUserId: result.userId,
    subscriptionAccountId: result.after[0]!.id,
    transactionAccountId: result.after[0]!.id,
  });
  expect(result.resetSubscription._tag).toBe("Failure");
  expect(result.resetTransaction._tag).toBe("Failure");
  expect(result.resetReservation._tag).toBe("Failure");
});
