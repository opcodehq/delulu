import { readdirSync, readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { PgMigrator } from "@effect/sql-pg";
import { Effect } from "effect";
import { Migrator, SqlClient } from "effect/sql";
import { executeSqlScript } from "./sql-script";

export const migrationsDirectory = resolve(
  import.meta.dirname,
  "../migrations"
);
const migrationNamePattern = /^(\d{4})_([a-z0-9_]+)\.sql$/;

export const sqlMigrationLoader: Migrator.Loader = Effect.try({
  try: () =>
    readdirSync(migrationsDirectory)
      .filter((file) => migrationNamePattern.test(file))
      .sort()
      .map((file) => {
        const match = migrationNamePattern.exec(basename(file));
        if (!match) {
          throw new Error(`Invalid migration filename: ${file}`);
        }
        const sqlText = readFileSync(
          resolve(migrationsDirectory, file),
          "utf8"
        );
        return [
          Number(match[1]),
          match[2],
          Effect.succeed(executeSqlScript(sqlText)),
        ] as const;
      }),
  catch: (cause) =>
    new Migrator.MigrationError({
      kind: "Failed",
      cause,
      message: "Unable to load SQL migrations",
    }),
});

/**
 * Apply each pending migration in its own transaction. PostgreSQL rejects an
 * enum value added earlier in the same transaction (0032 adds `approver`, 0034
 * uses it), so an upgrade spanning both must commit between them.
 */
export const runMigrations = (options: {
  readonly loader?: Migrator.Loader;
  readonly table: string;
}) =>
  Effect.gen(function* () {
    const migrations = yield* options.loader ?? sqlMigrationLoader;
    const names = new Map<number, string>();
    for (const [id, name] of migrations) {
      if (names.has(id)) {
        return yield* new Migrator.MigrationError({
          kind: "Duplicates",
          message: "Found duplicate migration IDs",
        });
      }
      names.set(id, name);
    }
    const applied: Array<readonly [id: number, name: string]> = [];
    for (const [id] of migrations) {
      const step = yield* PgMigrator.run({
        // PgMigrator evaluates this loader after acquiring its journal lock.
        loader: Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const rows = yield* sql<{ migration_id: number; name: string }>`
            SELECT migration_id, name FROM ${sql(options.table)}`.withoutTransform.pipe(
            Effect.mapError(
              (cause) =>
                new Migrator.MigrationError({
                  kind: "Failed",
                  cause,
                  message: "Unable to validate applied migration names",
                })
            )
          );
          const recorded = new Set<number>();
          let head = 0;
          for (const row of rows) {
            recorded.add(row.migration_id);
            head = Math.max(head, row.migration_id);
            const expected = names.get(row.migration_id);
            if (expected !== undefined && expected !== row.name) {
              return yield* new Migrator.MigrationError({
                kind: "BadState",
                message: `Applied migration ${row.migration_id} is named "${row.name}"; loaded name is "${expected}"`,
              });
            }
          }
          // PgMigrator skips every ID at or below the journal head. Check
          // only steps this binary knows, so older readers can still run.
          for (const [knownId, name] of names) {
            if (knownId <= head && !recorded.has(knownId)) {
              return yield* new Migrator.MigrationError({
                kind: "BadState",
                message: `Missing migration ${knownId} "${name}" below journal head ${head}`,
              });
            }
          }
          return migrations.filter(([candidate]) => candidate <= id);
        }),
        table: options.table,
      });
      applied.push(...step);
    }
    return applied;
  });
