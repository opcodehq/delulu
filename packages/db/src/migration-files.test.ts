import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { expect, it } from "vitest";
import { validateMigrations } from "./migration-lint";
import { loadSqlMigrations } from "./migrations";

function load(names: string[]) {
  const directory = mkdtempSync(join(tmpdir(), "delulu-sql-"));
  try {
    for (const name of names) {
      writeFileSync(join(directory, name), "SELECT 1;");
    }
    return Effect.runSync(Effect.result(loadSqlMigrations(directory)));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

it.each([
  { names: [] },
  { names: ["0001_first.sql", "0003_third.sql"] },
  { names: ["0001_first.sql", "0001_second.sql"] },
  { names: ["0001_first.sql", "0002-bad.sql"] },
  { names: ["0001_first.sql", "0002_second.SQL"] },
])("rejects an incomplete or malformed SQL package before migration %#", ({
  names,
}) => {
  expect(load(names)).toMatchObject({
    _tag: "Failure",
    failure: { kind: "Failed" },
  });
  expect(
    validateMigrations({
      files: names.map((name) => ({ name, sql: "SELECT 1;" })),
    })
  ).not.toEqual([]);
});

it("loads ordered migration IDs and names without treating notes as SQL", () => {
  const result = load(["0002_second_step.sql", "README.md", "0001_first.sql"]);
  expect(
    result._tag === "Success" && result.success.map(([id, name]) => [id, name])
  ).toEqual([
    [1, "first"],
    [2, "second_step"],
  ]);
});
