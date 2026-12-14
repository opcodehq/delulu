import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseMigrationFile, readMigrationFiles } from "./migration-files";

const downMigrationPattern = /\bdown\s+migration\b|--\s*down\b|^\s*down\s*:/im;
const deploymentUnsafePatterns = [
  /\bdrop\s+(?:table|column|type|view|materialized\s+view|index|schema)\b/i,
  /\btruncate\b/i,
  /\bdelete\s+from\b/i,
  /\brename\s+(?:column|table)\b/i,
  /\balter\s+table[\s\S]*?\b(?:drop\s+constraint|rename\s+to)\b/i,
  /\balter\s+column[\s\S]*?\b(?:type|set\s+not\s+null|drop\s+default)\b/i,
];
const reviewedContractPattern = /--\s*deployment-safe-contract:\s*\S+/i;

export interface MigrationLintInput {
  readonly files: ReadonlyArray<{
    readonly name: string;
    readonly sql: string;
  }>;
  readonly changedTrackedFiles?: ReadonlyArray<{
    readonly status: string;
    readonly name: string;
  }>;
}

export const validateMigrations = ({
  files,
  changedTrackedFiles = [],
}: MigrationLintInput): string[] => {
  const errors: string[] = files.length ? [] : ["No SQL migrations found"];
  const sorted = [...files].sort((left, right) =>
    left.name.localeCompare(right.name)
  );
  sorted.forEach((file, index) => {
    const parsed = parseMigrationFile(file.name, index);
    if (parsed.error) {
      errors.push(parsed.error);
    }
    if (downMigrationPattern.test(file.sql)) {
      errors.push(`${file.name}: down migrations are not allowed`);
    }
  });
  for (const changed of changedTrackedFiles) {
    if (changed.status !== "A") {
      errors.push(`${changed.name}: merged migrations are immutable`);
    }
    if (changed.status === "A") {
      const file = files.find(
        (candidate) =>
          changed.name === candidate.name ||
          changed.name.endsWith(`/${candidate.name}`)
      );
      if (
        file &&
        deploymentUnsafePatterns.some((pattern) => pattern.test(file.sql)) &&
        !reviewedContractPattern.test(file.sql)
      ) {
        errors.push(
          `${changed.name}: destructive migrations require an expand/contract release and a deployment-safe-contract reason`
        );
      }
    }
  }
  return errors;
};

export const inspectMigrations = (directory: string) => {
  const files = readMigrationFiles(directory);
  // Resolve both Git paths from the directory whose SQL we actually read.
  // Package scripts run below the repo root, and diff omits untracked files.
  const git = (...args: string[]) => {
    try {
      return execFileSync("git", args, { cwd: directory, encoding: "utf8" })
        .split("\n")
        .filter(Boolean);
    } catch (cause) {
      throw new Error("Unable to compare migrations with origin/main", {
        cause,
      });
    }
  };
  const changedTrackedFiles = git(
    "diff",
    "--relative",
    "--no-renames",
    "--name-status",
    "origin/main",
    "--",
    "."
  ).map((line) => {
    const [status, name] = line.split("\t");
    return { status: status ?? "", name: name ?? line };
  });
  for (const name of git("ls-files", "--others", "--", "*.sql")) {
    changedTrackedFiles.push({ status: "A", name });
  }
  const errors = validateMigrations({ files, changedTrackedFiles });
  return { files, errors };
};

const run = () => {
  const { files, errors } = inspectMigrations(
    resolve(import.meta.dirname, "../migrations")
  );
  if (errors.length > 0) {
    for (const error of errors) {
      console.error(error);
    }
    process.exitCode = 1;
  } else {
    console.log(`Validated ${files.length} forward-only migration(s)`);
  }
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  run();
}
