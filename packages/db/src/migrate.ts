import { normalizePostgresUrl } from "@delulu/core";
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { PgClient } from "@effect/sql-pg";
import {
  Config,
  Effect,
  String as EffectString,
  Layer,
  Redacted,
} from "effect";
import { SqlClient } from "effect/sql";
import {
  compareMigrationHistory,
  type JournalRow,
  migrationNames,
  runMigrations,
  sqlMigrationLoader,
} from "./migrations";
import { makePostgresTypes } from "./postgres-types";

const DatabaseUrl = Config.Redacted("DATABASE_URL").pipe(
  Config.withDefault(
    Redacted.make("postgres://delulu:delulu@localhost:5432/delulu")
  )
);

const PgLive = Layer.unwrap(
  Effect.map(DatabaseUrl, (url) =>
    PgClient.layer({
      types: makePostgresTypes(),
      url: Redacted.make(normalizePostgresUrl(Redacted.value(url))),
      transformQueryNames: EffectString.camelToSnake,
      transformResultNames: EffectString.snakeToCamel,
      transformJson: true,
    })
  )
);

const migrations = runMigrations({ table: "effect_sql_migrations" });
const describe = (row: JournalRow) =>
  String(row.migration_id).padStart(4, "0") + " " + row.name;
const status = Effect.gen(function* () {
  const names = yield* migrationNames(yield* sqlMigrationLoader);
  const sql = yield* SqlClient.SqlClient;
  const snapshot = yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY`;
      yield* sql`SET LOCAL lock_timeout='2s'`;
      yield* sql`SET LOCAL statement_timeout='10s'`;
      // Refuse partial rows when a policy would filter the journal for this role.
      yield* sql`SET LOCAL row_security = off`;
      const [journal] = yield* sql<{ schema_name: string }>`
      SELECT n.nspname AS schema_name FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
      WHERE c.oid=pg_catalog.to_regclass('effect_sql_migrations') AND c.relkind IN ('r','p')`
        .withoutTransform;
      if (!journal) {
        return yield* Effect.fail(
          new Error(
            "No visible migration journal in the current search path. Applied history is unknown."
          )
        );
      }
      const rows =
        yield* sql<JournalRow>`SELECT migration_id,name FROM effect_sql_migrations ORDER BY migration_id`
          .withoutTransform;
      return { schema: journal.schema_name, rows };
    })
  );
  yield* Effect.log("Journal schema " + snapshot.schema);
  const { conflicts, unknown, pending } = compareMigrationHistory(
    names,
    snapshot.rows
  );
  for (const row of snapshot.rows) {
    yield* Effect.log(
      (names.has(row.migration_id) ? "Recorded " : "Unknown ") + describe(row)
    );
  }
  for (const conflict of conflicts) {
    yield* Effect.logError(conflict);
  }
  if (conflicts.length || unknown.length) {
    return yield* Effect.fail(
      new Error(
        "Migration journal differs from the loaded files. Inspect the recorded history before upgrading."
      )
    );
  }
  for (const row of pending) {
    yield* Effect.log("Pending " + describe(row));
  }
  yield* Effect.log(
    `${snapshot.rows.length} recorded, ${pending.length} pending. Schema contents have not been verified.`
  );
});

const command = process.argv[2] ?? "up";
if (command === "status") {
  NodeRuntime.runMain(
    status.pipe(Effect.provide(PgLive), Effect.provide(NodeServices.layer))
  );
} else if (command === "up") {
  NodeRuntime.runMain(
    migrations.pipe(Effect.provide(PgLive), Effect.provide(NodeServices.layer))
  );
} else {
  console.error(`Unknown migration command: ${command}`);
  process.exitCode = 1;
}
