import { readFileSync } from "node:fs";
import { PgClient } from "@effect/sql-pg";
import { Effect, String as EffectString, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { makePostgresTypes } from "../src/postgres-types";
import { executeSqlScript } from "../src/sql-script";

export const metaTestDatabase = () => advertisingTestDatabase("meta");
export const googleAdsTestDatabase = () => advertisingTestDatabase("google");
function advertisingTestDatabase(provider: "meta" | "google") {
  const schema = provider + "_ads_" + crypto.randomUUID().replaceAll("-", "");
  const pg = PgClient.layer({
    types: makePostgresTypes(),
    url: Redacted.make(
      process.env.DATABASE_URL ??
        "postgres://delulu:delulu@localhost:5432/delulu"
    ),
    startupParameters: { search_path: schema + ",public" },
    transformQueryNames: EffectString.camelToSnake,
    transformResultNames: EffectString.snakeToCamel,
    transformJson: false,
  });
  const create = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`CREATE SCHEMA ${sql(schema)}`;
        yield* sql`SET LOCAL search_path TO ${sql(schema)}, public`;
        if ((yield* sql`SELECT current_schema() AS name`)[0]?.name !== schema) {
          throw new Error("Missing isolated schema");
        }
        // Account creation writes users before workspaces. Acquire the two
        // foreign-key target locks in the same order across both proposals.
        yield* sql`LOCK TABLE public.users, public.workspaces IN SHARE ROW EXCLUSIVE MODE`;
        yield* executeSqlScript(
          readFileSync(
            new URL(
              "../proposals/" + provider + "-advertising.sql",
              import.meta.url
            ),
            "utf8"
          )
        );
      })
    );
  });
  const drop = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`DROP SCHEMA IF EXISTS ${sql(schema)} CASCADE`;
  });
  return { pg, create, drop };
}
