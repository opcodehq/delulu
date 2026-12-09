import { PgClient } from "@effect/sql-pg";
import { Effect, Redacted, Result } from "effect";
import { SqlClient } from "effect/sql";
import { describe, expect, it } from "vitest";
import { makePostgresTypes } from "../../src/postgres-types";

const url = Redacted.make(
  process.env.DATABASE_URL ?? "postgres://delulu:delulu@localhost:5432/delulu"
);

describe("PostgreSQL binary type registry", () => {
  it("preserves search vector bytes while database search remains available", async () => {
    const rows = await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql<{
          vector: Uint8Array;
          bytes: Uint8Array;
          matches: boolean;
          counter: bigint;
        }>`SELECT vector, tsvectorsend(vector) AS bytes,
            vector @@ to_tsquery('simple', 'alpha') AS matches,
            9007199254740993::bigint AS counter
          FROM (SELECT to_tsvector('simple', 'alpha beta alpha') AS vector) s`;
      }).pipe(
        Effect.provide(PgClient.layer({ url, types: makePostgresTypes() }))
      )
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.vector).toBeInstanceOf(Uint8Array);
    expect(rows[0]!.vector).toEqual(rows[0]!.bytes);
    expect(rows[0]!.matches).toBe(true);
    expect(rows[0]!.counter).toBe(9007199254740993n);
  });

  it("keeps the custom codec local to the configured client", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql`SELECT to_tsvector('simple', 'alpha') AS vector`;
      }).pipe(Effect.provide(PgClient.layer({ url })), Effect.result)
    );
    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result)) {
      expect(String(result.failure.reason.cause)).toContain(
        "no codec is registered for the type"
      );
    }
  });
});
