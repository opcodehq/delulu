import { resolve } from "node:path";
import { PgMigrator } from "@effect/sql-pg";
import { Effect } from "effect";
import { Migrator, SqlClient } from "effect/sql";
import { parseMigrationFile, readMigrationFiles } from "./migration-files";
import { executeSqlScript } from "./sql-script";

export const migrationsDirectory = resolve(
  import.meta.dirname,
  "../migrations"
);
export const loadSqlMigrations = (directory: string): Migrator.Loader =>
  Effect.try({
    try: () => {
      const files = readMigrationFiles(directory);
      if (files.length === 0) {
        throw new Error("No SQL migrations found");
      }
      return files.map((file, index) => {
        const parsed = parseMigrationFile(file.name, index);
        if ("error" in parsed) {
          throw new Error(parsed.error);
        }
        return [
          parsed.id,
          parsed.name,
          Effect.succeed(executeSqlScript(file.sql)),
        ] as const;
      });
    },
    catch: (cause) =>
      new Migrator.MigrationError({
        kind: "Failed",
        cause,
        message: "Unable to load SQL migrations",
      }),
  });

export const sqlMigrationLoader = loadSqlMigrations(migrationsDirectory);

export const migrationNames = Effect.fnUntraced(function* (
  migrations: readonly Migrator.ResolvedMigration[]
) {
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
  return names;
});

export interface JournalRow {
  migration_id: number;
  name: string;
}

export function compareMigrationHistory(
  names: ReadonlyMap<number, string>,
  rows: readonly JournalRow[]
) {
  const conflicts: string[] = [];
  const unknown: JournalRow[] = [];
  const pending: JournalRow[] = [];
  const recorded = new Set<number>();
  let head = 0;
  for (const row of rows) {
    const id = row.migration_id;
    if (recorded.has(id)) {
      conflicts.push(`Duplicate journal ID ${id}`);
    }
    recorded.add(id);
    head = Math.max(head, id);
    const expected = names.get(id);
    if (expected === undefined) {
      unknown.push(row);
    } else if (expected !== row.name) {
      conflicts.push(
        `Applied migration ${id} is named "${row.name}". Loaded name is "${expected}"`
      );
    }
  }
  // PgMigrator skips every ID at or below the journal head.
  let loadedHead = 0;
  for (const [id, name] of names) {
    loadedHead = Math.max(loadedHead, id);
    if (id > head) {
      pending.push({ migration_id: id, name });
    } else if (!recorded.has(id)) {
      conflicts.push(
        `Missing migration ${id} "${name}" below journal head ${head}`
      );
    }
  }
  // Only a strictly newer suffix is safe for an older binary to ignore.
  for (const row of unknown) {
    if (row.migration_id <= loadedHead) {
      conflicts.push(
        `Unknown migration ${row.migration_id} "${row.name}" within loaded history through ${loadedHead}`
      );
    }
  }
  return { conflicts, unknown, pending };
}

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
    const names = yield* migrationNames(migrations);
    const applied: Array<readonly [id: number, name: string]> = [];
    for (const [id] of migrations) {
      const step = yield* PgMigrator.run({
        // PgMigrator evaluates this loader after acquiring its journal lock.
        loader: Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          // Check visibility under the same lock and role as the journal read.
          // A filtered SELECT can hide even the entire applied history.
          const [journal] = yield* sql<{ readable: boolean }>`
            SELECT c.relkind IN ('r', 'p') AND NOT pg_catalog.row_security_active(c.oid) AS readable
            FROM pg_catalog.pg_class c
            WHERE c.oid = pg_catalog.to_regclass(pg_catalog.quote_ident(${options.table}))`.withoutTransform.pipe(
            Effect.mapError(
              (cause) =>
                new Migrator.MigrationError({
                  kind: "Failed",
                  cause,
                  message: "Unable to verify migration journal visibility",
                })
            )
          );
          if (!journal?.readable) {
            return yield* new Migrator.MigrationError({
              kind: "BadState",
              message:
                "Migration requires a visible journal table without active row filtering",
            });
          }
          const rows = yield* sql<JournalRow>`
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
          const { conflicts } = compareMigrationHistory(names, rows);
          if (conflicts.length) {
            return yield* new Migrator.MigrationError({
              kind: "BadState",
              message: conflicts[0]!,
            });
          }
          return migrations.filter(([candidate]) => candidate <= id);
        }),
        table: options.table,
      });
      applied.push(...step);
    }
    return applied;
  });
