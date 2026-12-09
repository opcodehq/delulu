import { readdirSync, readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { PgMigrator } from "@effect/sql-pg";
import { Effect } from "effect";
import { Migrator } from "effect/sql";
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
    const applied: Array<readonly [id: number, name: string]> = [];
    for (const [id] of migrations) {
      const step = yield* PgMigrator.run({
        loader: Effect.succeed(
          migrations.filter(([candidate]) => candidate <= id)
        ),
        table: options.table,
      });
      applied.push(...step);
    }
    return applied;
  });
