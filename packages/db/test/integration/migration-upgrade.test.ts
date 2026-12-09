import { NodeServices } from "@effect/platform-node";
import { PgClient } from "@effect/sql-pg";
import { Effect, String as EffectString, Layer, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { describe, expect, it } from "vitest";
import { runMigrations, sqlMigrationLoader } from "../../src/migrations";
import { makePostgresTypes } from "../../src/postgres-types";

const baseUrl =
  process.env.DATABASE_URL ?? "postgres://delulu:delulu@localhost:5432/delulu";

const databaseLayer = (url: string) =>
  PgClient.layer({
    types: makePostgresTypes(),
    url: Redacted.make(url),
    transformQueryNames: EffectString.camelToSnake,
    transformResultNames: EffectString.snakeToCamel,
    transformJson: true,
  });

const services = (url: string) =>
  Layer.merge(databaseLayer(url), NodeServices.layer);

const withDatabase = <A, E>(
  url: string,
  effect: Effect.Effect<A, E, Layer.Success<ReturnType<typeof services>>>
) => Effect.runPromise(effect.pipe(Effect.provide(services(url))));

/** Production databases upgrade from an earlier head; CI otherwise only migrates empty databases. */
const PRODUCTION_HEAD = 29;

describe("migration upgrades", () => {
  it("upgrades a committed earlier schema to the latest migration", async () => {
    const database = `migration_upgrade_${crypto.randomUUID().replaceAll("-", "")}`;
    const target = new URL(baseUrl);
    target.pathname = `/${database}`;
    await withDatabase(
      baseUrl,
      Effect.flatMap(SqlClient.SqlClient, (sql) =>
        sql.unsafe(`CREATE DATABASE ${database}`)
      )
    );
    try {
      const table = "effect_sql_migrations";
      await withDatabase(
        target.toString(),
        runMigrations({
          table,
          loader: sqlMigrationLoader.pipe(
            Effect.map((migrations) =>
              migrations.filter(([id]) => id <= PRODUCTION_HEAD)
            )
          ),
        })
      );
      const applied = await withDatabase(
        target.toString(),
        runMigrations({ table })
      );
      const all = await Effect.runPromise(sqlMigrationLoader);
      expect(applied.map(([id]) => id)).toEqual(
        all.map(([id]) => id).filter((id) => id > PRODUCTION_HEAD)
      );
      const roles = await withDatabase(
        target.toString(),
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) =>
            sql<{
              role: string;
            }>`SELECT unnest(enum_range(NULL::workspace_role))::text AS role`
        )
      );
      expect(roles.map((row) => row.role)).toContain("approver");
    } finally {
      await withDatabase(
        baseUrl,
        Effect.flatMap(SqlClient.SqlClient, (sql) =>
          sql.unsafe(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`)
        )
      );
    }
  }, 120_000);
});
