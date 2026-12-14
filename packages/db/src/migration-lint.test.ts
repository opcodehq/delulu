import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { inspectMigrations, validateMigrations } from "./migration-lint";

describe("migration lint", () => {
  it("accepts a sequential additive migration set", () => {
    expect(
      validateMigrations({
        files: [{ name: "0001_initial.sql", sql: "CREATE TABLE users();" }],
      })
    ).toEqual([]);
  });

  it("rejects gaps, down migrations, and edits to merged files", () => {
    const errors = validateMigrations({
      files: [
        { name: "0001_initial.sql", sql: "CREATE TABLE users();" },
        {
          name: "0003_rollback.sql",
          sql: "-- down migration\nDROP TABLE users;",
        },
      ],
      changedTrackedFiles: [
        { status: "M", name: "packages/db/migrations/0001_initial.sql" },
      ],
    });
    expect(errors).toHaveLength(3);
  });

  it("requires explicit review for deployment-sensitive contract migrations", () => {
    const changedTrackedFiles = [
      { status: "A", name: "packages/db/migrations/0002_contract.sql" },
    ];
    const unsafe = validateMigrations({
      files: [
        { name: "0001_initial.sql", sql: "CREATE TABLE users();" },
        { name: "0002_contract.sql", sql: "DROP TABLE legacy_users;" },
      ],
      changedTrackedFiles,
    });
    const reviewed = validateMigrations({
      files: [
        { name: "0001_initial.sql", sql: "CREATE TABLE users();" },
        {
          name: "0002_contract.sql",
          sql: "-- deployment-safe-contract: old API stopped reading this table\nDROP TABLE legacy_users;",
        },
      ],
      changedTrackedFiles,
    });
    expect(unsafe).toHaveLength(1);
    expect(reviewed).toEqual([]);
  });

  it.each([
    "DROP VIEW legacy_users;",
    "DROP MATERIALIZED VIEW legacy_stats;",
    "DROP INDEX legacy_users_email_idx;",
    "DROP SCHEMA legacy CASCADE;",
    "ALTER TABLE users DROP CONSTRAINT users_email_key;",
    "ALTER TABLE users RENAME TO legacy_users;",
  ])("recognizes additional contract operation: %s", (sql) => {
    const errors = validateMigrations({
      files: [
        { name: "0001_initial.sql", sql: "CREATE TABLE users();" },
        { name: "0002_contract.sql", sql },
      ],
      changedTrackedFiles: [
        { status: "A", name: "packages/db/migrations/0002_contract.sql" },
      ],
    });

    expect(errors).toHaveLength(1);
  });
});

it("finds edits and staged and untracked unsafe additions from the package directory", () => {
  const root = mkdtempSync(join(tmpdir(), "delulu-migration-lint-"));
  try {
    const directory = join(root, "packages/db/migrations");
    mkdirSync(directory, { recursive: true });
    const git = (...args: string[]) =>
      execFileSync("git", args, {
        cwd: root,
        encoding: "utf8",
        env: {
          PATH: process.env.PATH,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
        },
      }).trim();
    git("init", "--quiet");
    const write = (name: string, sql: string) =>
      writeFileSync(join(directory, name), sql);
    write("0001_initial.sql", "CREATE TABLE users();");
    git("add", "packages/db/migrations");
    git("update-ref", "refs/remotes/origin/main", git("write-tree"));
    expect(inspectMigrations(directory).errors).toEqual([]);
    write("0001_initial.sql", "CREATE TABLE users(id int);");
    write("0002_cleanup.sql", "DROP TABLE users;");
    git("add", "packages/db/migrations");
    write("0003_cleanup.sql", "TRUNCATE customers;");
    expect(inspectMigrations(directory).errors).toEqual([
      expect.stringContaining(
        "0001_initial.sql: merged migrations are immutable"
      ),
      expect.stringContaining("0002_cleanup.sql: destructive migrations"),
      expect.stringContaining("0003_cleanup.sql: destructive migrations"),
    ]);
    rmSync(join(directory, "0001_initial.sql"));
    expect(inspectMigrations(directory).errors).toContain(
      "0001_initial.sql: merged migrations are immutable"
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
