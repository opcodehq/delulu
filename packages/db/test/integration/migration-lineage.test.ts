import { spawnSync } from "node:child_process";
import { NodeServices } from "@effect/platform-node";
import { PgClient, PgMigrator } from "@effect/sql-pg";
import { Effect, Layer, Redacted } from "effect";
import { type Migrator, SqlClient } from "effect/sql";
import { expect, it } from "vitest";
import { runMigrations, sqlMigrationLoader } from "../../src/migrations";
import { makePostgresTypes } from "../../src/postgres-types";

const baseUrl =
  process.env.DATABASE_URL ?? "postgres://delulu:delulu@localhost:5432/delulu";
const services = (url: string) =>
  Layer.merge(
    PgClient.layer({ types: makePostgresTypes(), url: Redacted.make(url) }),
    NodeServices.layer
  );
const withDatabase = <A, E>(
  url: string,
  effect: Effect.Effect<A, E, Layer.Success<ReturnType<typeof services>>>
) => Effect.runPromise(effect.pipe(Effect.provide(services(url))));
const isolatedDatabase = async <A>(test: (url: string) => Promise<A>) => {
  const database = `migration_lineage_${crypto.randomUUID().replaceAll("-", "")}`;
  const target = new URL(baseUrl);
  target.pathname = `/${database}`;
  await withDatabase(
    baseUrl,
    Effect.flatMap(SqlClient.SqlClient, (sql) =>
      sql.unsafe(`CREATE DATABASE ${database}`)
    )
  );
  try {
    return await test(target.toString());
  } finally {
    await withDatabase(
      baseUrl,
      Effect.flatMap(SqlClient.SqlClient, (sql) =>
        sql.unsafe(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`)
      )
    );
  }
};
const migration = (
  id: number,
  name: string,
  effect: Effect.Effect<unknown, unknown, SqlClient.SqlClient>
): Migrator.ResolvedMigration => [id, name, Effect.succeed(effect)];
const run = (migrations: readonly Migrator.ResolvedMigration[]) =>
  runMigrations({
    table: "lineage_journal",
    loader: Effect.succeed(migrations),
  });

it("rejects a loaded ID whose applied journal name belongs to a different migration lineage", async () =>
  isolatedDatabase(async (url) => {
    const result = await withDatabase(
      url,
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* run([
          migration(
            45,
            "unrelated_change",
            sql`CREATE TABLE original_lineage (id integer)`
          ),
        ]);
        const outcome = yield* run([
          migration(
            45,
            "expected_change",
            sql`CREATE TABLE expected_lineage (id integer)`
          ),
        ]).pipe(Effect.result);
        const journal = yield* sql<{
          migration_id: number;
          name: string;
        }>`SELECT migration_id,name FROM lineage_journal`;
        const marker = yield* sql<{
          name: string | null;
        }>`SELECT to_regclass('expected_lineage')::text AS name`;
        return { outcome, journal, marker };
      })
    );
    expect(result.outcome._tag).toBe("Failure");
    if (result.outcome._tag === "Failure") {
      expect(result.outcome.failure).toMatchObject({
        _tag: "MigrationError",
        kind: "BadState",
      });
    }
    expect(result.journal).toEqual([
      { migration_id: 45, name: "unrelated_change" },
    ]);
    expect(result.marker).toEqual([{ name: null }]);
  }));

it("matching known history remains a no-op for older loaders with unknown higher journal IDs", async () =>
  isolatedDatabase(async (url) => {
    const result = await withDatabase(
      url,
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const first = migration(
          1,
          "first",
          sql`CREATE TABLE known_history (id integer)`
        );
        yield* run([
          first,
          migration(
            2,
            "newer_release",
            sql`CREATE TABLE newer_history (id integer)`
          ),
        ]);
        const older = yield* run([first]);
        const journal = yield* sql<{
          migration_id: number;
          name: string;
        }>`SELECT migration_id,name FROM lineage_journal ORDER BY migration_id`;
        return { older, journal };
      })
    );
    expect(result.older).toEqual([]);
    expect(result.journal).toEqual([
      { migration_id: 1, name: "first" },
      { migration_id: 2, name: "newer_release" },
    ]);
  }));

it("a higher journal head cannot conceal a mismatched older loaded name", async () =>
  isolatedDatabase(async (url) => {
    const outcome = await withDatabase(
      url,
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* run([
          migration(1, "wrong_lineage", Effect.void),
          migration(2, "newer_release", Effect.void),
        ]);
        return yield* run([
          migration(
            1,
            "expected_lineage",
            sql`CREATE TABLE must_not_run (id integer)`
          ),
        ]).pipe(Effect.result);
      })
    );
    expect(outcome._tag).toBe("Failure");
    if (outcome._tag === "Failure") {
      expect(outcome.failure).toMatchObject({
        _tag: "MigrationError",
        kind: "BadState",
      });
    }
  }));

it("duplicate IDs fail before an earlier unique migration or journal creation can commit", async () =>
  isolatedDatabase(async (url) => {
    const result = await withDatabase(
      url,
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const outcome = yield* run([
          migration(1, "first", sql`CREATE TABLE must_not_run (id integer)`),
          migration(2, "second", Effect.void),
          migration(2, "duplicate", Effect.void),
        ]).pipe(Effect.result);
        const tables = yield* sql<{
          body: string | null;
          journal: string | null;
        }>`SELECT to_regclass('must_not_run')::text AS body,to_regclass('lineage_journal')::text AS journal`;
        return { outcome, tables };
      })
    );
    expect(result.outcome._tag).toBe("Failure");
    if (result.outcome._tag === "Failure") {
      expect(result.outcome.failure).toMatchObject({
        _tag: "MigrationError",
        kind: "Duplicates",
      });
    }
    expect(result.tables).toEqual([{ body: null, journal: null }]);
  }));

it("rechecks lineage when another connection commits between individual steps", async () =>
  isolatedDatabase(async (url) => {
    let firstCommitted!: () => void;
    const committed = new Promise<void>((resolve) => {
      firstCommitted = resolve;
    });
    let continueFirst!: () => void;
    const secondCommitted = new Promise<void>((resolve) => {
      continueFirst = resolve;
    });
    const first = withDatabase(
      url,
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        let transactions = 0;
        // Pause only after the real first transaction has committed and released its lock.
        const observed = new Proxy(sql, {
          get(target, key, receiver) {
            if (key !== "withTransaction") {
              return Reflect.get(target, key, receiver);
            }
            return (effect: Parameters<typeof sql.withTransaction>[0]) =>
              sql.withTransaction(effect).pipe(
                Effect.tap(() => {
                  transactions++;
                  return transactions === 1
                    ? Effect.promise(async () => {
                        firstCommitted();
                        await secondCommitted;
                      })
                    : Effect.void;
                })
              );
          },
        });
        return yield* run([
          migration(1, "first", sql`CREATE TABLE first_step (id integer)`),
          migration(
            2,
            "expected_second",
            sql`CREATE TABLE expected_second (id integer)`
          ),
        ]).pipe(
          Effect.provideService(SqlClient.SqlClient, observed),
          Effect.result
        );
      })
    );
    await Promise.race([
      committed,
      first.then(() => {
        throw new Error("First runner ended before its commit barrier");
      }),
    ]);
    try {
      await withDatabase(
        url,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          // This is the existing upstream runner, simulating a concurrent older deployment.
          yield* PgMigrator.run({
            table: "lineage_journal",
            loader: Effect.succeed([
              migration(
                2,
                "other_second",
                sql`CREATE TABLE concurrent_second (id integer)`
              ),
            ]),
          });
        })
      );
    } finally {
      continueFirst();
    }
    const result = await first;
    expect(result._tag).toBe("Failure");
    if (result._tag === "Failure") {
      expect(result.failure).toMatchObject({
        _tag: "MigrationError",
        kind: "BadState",
      });
    }
    const rows = await withDatabase(
      url,
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql<{
          first: string | null;
          expected: string | null;
          concurrent: string | null;
        }>`SELECT to_regclass('first_step')::text AS first,to_regclass('expected_second')::text AS expected,to_regclass('concurrent_second')::text AS concurrent`;
      })
    );
    expect(rows).toEqual([
      { first: "first_step", expected: null, concurrent: "concurrent_second" },
    ]);
  }));

it("same-lineage concurrent runners apply each migration only once", async () =>
  isolatedDatabase(async (url) => {
    await withDatabase(
      url,
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) => sql`CREATE TABLE step_effects (id integer PRIMARY KEY)`
      )
    );
    const execute = () =>
      withDatabase(
        url,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          return yield* run([
            migration(1, "first", sql`INSERT INTO step_effects VALUES (1)`),
            migration(2, "second", sql`INSERT INTO step_effects VALUES (2)`),
          ]);
        })
      );
    const results = await Promise.all([execute(), execute()]);
    expect(results.flat().sort(([a], [b]) => a - b)).toEqual([
      [1, "first"],
      [2, "second"],
    ]);
    const rows = await withDatabase(
      url,
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) => sql<{ id: number }>`SELECT id FROM step_effects ORDER BY id`
      )
    );
    expect(rows).toEqual([{ id: 1 }, { id: 2 }]);
  }));

it("rejects a missing known step below the journal head before running later SQL", async () =>
  isolatedDatabase(async (url) => {
    await withDatabase(
      url,
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const first = migration(1, "one", Effect.void);
        const third = migration(3, "three", Effect.void);
        yield* run([first, third]);
        const outcome = yield* run([
          first,
          migration(2, "two", sql`CREATE TABLE skipped_step(id integer)`),
          third,
          migration(4, "four", sql`CREATE TABLE later_step(id integer)`),
        ]).pipe(Effect.result);
        expect(outcome).toMatchObject({
          _tag: "Failure",
          failure: { kind: "BadState" },
        });
        expect(
          yield* sql`SELECT migration_id FROM lineage_journal ORDER BY migration_id`
        ).toEqual([{ migration_id: 1 }, { migration_id: 3 }]);
        expect(
          yield* sql`SELECT to_regclass('skipped_step') AS skipped,to_regclass('later_step') AS later`
        ).toEqual([{ skipped: null, later: null }]);
      })
    );
  }));

it("reports missing or divergent journals without creating or changing history", async () =>
  isolatedDatabase(async (url) => {
    const status = () => {
      const processResult = spawnSync(
        process.execPath,
        ["--import", "tsx", "src/migrate.ts", "status"],
        {
          cwd: new URL("../../", import.meta.url),
          env: { ...process.env, DATABASE_URL: url },
          encoding: "utf8",
          timeout: 8000,
        }
      );
      if (processResult.error) {
        throw processResult.error;
      }
      return {
        code: processResult.status,
        output: processResult.stdout + processResult.stderr,
      };
    };
    const absent = status();
    expect(absent.output).toContain("No visible migration journal");
    expect(absent.code).toBe(1);
    await withDatabase(
      url,
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        expect(
          yield* sql`SELECT to_regclass('effect_sql_migrations') AS journal`
        ).toEqual([{ journal: null }]);
        yield* sql`CREATE TABLE effect_sql_migrations (migration_id integer PRIMARY KEY,name text NOT NULL,created_at timestamptz DEFAULT now())`;
        yield* sql`INSERT INTO effect_sql_migrations VALUES (1,'initial_schema')`;
      })
    );
    const prefix = status();
    expect(prefix.output).toContain("Pending 0002 auth");
    expect(prefix.code).toBe(0);
    await withDatabase(
      url,
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`INSERT INTO effect_sql_migrations VALUES (3,'other_history'),(9999,'later_release')`;
      })
    );
    const divergent = status();
    expect(divergent.output).toContain("Missing migration 2");
    expect(divergent.output).toContain("other_history");
    expect(divergent.output).toContain("domain_services");
    expect(divergent.output).toContain("Unknown 9999 later_release");
    expect(divergent.code).toBe(1);
    const rows = await withDatabase(
      url,
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql`SELECT migration_id,name FROM effect_sql_migrations ORDER BY migration_id`
      )
    );
    expect(rows).toEqual([
      { migration_id: 1, name: "initial_schema" },
      { migration_id: 3, name: "other_history" },
      { migration_id: 9999, name: "later_release" },
    ]);
    await withDatabase(
      url,
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const migrations = yield* sqlMigrationLoader;
        yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id=3`;
        for (const [id, name] of migrations) {
          if (id !== 1) {
            yield* sql`INSERT INTO effect_sql_migrations (migration_id,name) VALUES (${id},${name})`;
          }
        }
      })
    );
    const newer = status();
    expect(newer.output).toContain("Unknown 9999 later_release");
    expect(newer.output).not.toContain("Missing migration");
    expect(newer.code).toBe(1);
  }));

it("refuses to advance across an unknown earlier journal entry", async () =>
  isolatedDatabase(async (url) => {
    await withDatabase(
      url,
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const first = migration(1, "one", Effect.void);
        yield* run([first, migration(2, "other_history", Effect.void)]);
        const outcome = yield* run([
          first,
          migration(3, "three", sql`CREATE TABLE later_step(id integer)`),
        ]).pipe(Effect.result);
        expect(outcome).toMatchObject({
          _tag: "Failure",
          failure: { kind: "BadState" },
        });
        expect(yield* sql`SELECT to_regclass('later_step') AS later`).toEqual([
          { later: null },
        ]);
        expect(
          yield* sql`SELECT migration_id FROM lineage_journal ORDER BY migration_id`
        ).toEqual([{ migration_id: 1 }, { migration_id: 2 }]);
      })
    );
  }));

it("refuses to advance over a filtered journal even when visible steps match", async () =>
  isolatedDatabase(async (url) => {
    await withDatabase(
      url,
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const first = migration(1, "one", Effect.void);
        yield* run([first, migration(2, "other_history", Effect.void)]);
        yield* sql`ALTER TABLE lineage_journal ENABLE ROW LEVEL SECURITY`;
        yield* sql`CREATE POLICY partial_history ON lineage_journal USING (migration_id <> 2)`;
        const outcome = yield* sql.withTransaction(
          Effect.gen(function* () {
            yield* sql`GRANT ALL ON lineage_journal TO pg_monitor`;
            yield* sql`GRANT CREATE ON SCHEMA public TO pg_monitor`;
            yield* sql`SET LOCAL ROLE pg_monitor`;
            expect(
              yield* sql`SELECT migration_id FROM lineage_journal`
            ).toEqual([{ migration_id: 1 }]);
            return yield* run([
              first,
              migration(3, "three", sql`CREATE TABLE later_step(id integer)`),
            ]).pipe(Effect.result);
          })
        );
        expect(outcome).toMatchObject({
          _tag: "Failure",
          failure: { kind: "BadState" },
        });
        expect(yield* sql`SELECT to_regclass('later_step') AS later`).toEqual([
          { later: null },
        ]);
        expect(
          yield* sql`SELECT migration_id FROM lineage_journal ORDER BY migration_id`
        ).toEqual([{ migration_id: 1 }, { migration_id: 2 }]);
      })
    );
  }));
