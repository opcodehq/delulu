import { PgClient } from "@effect/sql-pg";
import { Effect, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { describe, expect, it } from "vitest";
import { makePostgresTypes } from "../../src/postgres-types";
import { executeSqlScript } from "../../src/sql-script";

const DatabaseLive = PgClient.layer({
  types: makePostgresTypes(),
  url: Redacted.make(
    process.env.DATABASE_URL ?? "postgres://delulu:delulu@localhost:5432/delulu"
  ),
});

describe("PostgreSQL migration scripts", () => {
  it("preserves functions, nested DO blocks, comments, and delimiter collisions", async () => {
    const values = await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            yield* executeSqlScript(String.raw`
              CREATE TEMP TABLE script_values (value text) ON COMMIT DROP;
              CREATE FUNCTION pg_temp.script_value() RETURNS text
              LANGUAGE plpgsql AS $function$
                BEGIN RETURN 'quoted ''; value'; END;
              $function$;
              -- A comment with a semicolon; and a dollar marker $$
              /* Nested /* block; */ comment; */
              INSERT INTO script_values VALUES (pg_temp.script_value());
              DO $nested$ BEGIN
                INSERT INTO script_values VALUES (
                  '$delulu_sql_0$; $delulu_block_0$'
                );
              END; $nested$;
              INSERT INTO script_values VALUES (E'backslash\\; quote\'; value');
            `);
            return yield* sql<{ value: string }>`
              SELECT value FROM script_values ORDER BY value`;
          })
        );
      }).pipe(Effect.provide(DatabaseLive))
    );
    expect(values).toEqual([
      { value: "$delulu_sql_0$; $delulu_block_0$" },
      { value: "backslash\\; quote'; value" },
      { value: "quoted '; value" },
    ]);
  });

  it("rolls back preceding DDL and inserts when a later statement fails", async () => {
    const tableName = `migration_rollback_${crypto.randomUUID().replaceAll("-", "")}`;
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const failed = yield* sql
          .withTransaction(
            executeSqlScript(`
              CREATE TABLE ${tableName} (value integer);
              INSERT INTO ${tableName} VALUES (1);
              SELECT 1 / 0;
            `)
          )
          .pipe(Effect.result);
        const tables = yield* sql<{ name: string | null }>`
          SELECT to_regclass(${tableName})::text AS name`;
        return { failed, tables };
      }).pipe(Effect.provide(DatabaseLive))
    );
    expect(result.failed._tag).toBe("Failure");
    expect(result.tables).toEqual([{ name: null }]);
  });
});
