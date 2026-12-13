import { readFileSync } from "node:fs";
import { NodeServices } from "@effect/platform-node";
import { PgClient } from "@effect/sql-pg";
import { Effect, String as EffectString, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { runMigrations } from "../src/migrations";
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
    startupParameters: { search_path: schema },
    transformQueryNames: EffectString.camelToSnake,
    transformResultNames: EffectString.snakeToCamel,
    transformJson: false,
  });
  const create = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    // Keep foreign keys local. Dropping a proposal that references shared
    // users and workspaces takes exclusive locks against parallel suites.
    yield* sql`CREATE SCHEMA ${sql(schema)}`;
    if ((yield* sql`SELECT current_schema() AS name`)[0]?.name !== schema) {
      throw new Error("Missing isolated schema");
    }
    yield* runMigrations({ table: "effect_sql_migrations" });
    yield* executeSqlScript(
      readFileSync(
        new URL(
          "../proposals/" + provider + "-advertising.sql",
          import.meta.url
        ),
        "utf8"
      )
    );
  });
  const drop = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`DROP SCHEMA IF EXISTS ${sql(schema)} CASCADE`;
  });
  return {
    pg,
    create: create.pipe(Effect.provide([pg, NodeServices.layer])),
    drop,
  };
}
