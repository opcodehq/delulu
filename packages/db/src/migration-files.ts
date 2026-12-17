import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const migrationNamePattern = /^(\d{4})_([a-z0-9_]+)\.sql$/;

export const readMigrationFiles = (directory: string) =>
  readdirSync(directory)
    .filter((name) => name.toLowerCase().endsWith(".sql"))
    .sort()
    .map((name) => ({
      name,
      sql: readFileSync(resolve(directory, name), "utf8"),
    }));

// Both the packaged runner and CI need an unbroken sequence starting at 0001.
export function parseMigrationFile(filename: string, index: number) {
  const match = migrationNamePattern.exec(filename);
  if (!match) {
    return { error: `${filename}: expected NNNN_snake_case.sql` };
  }
  const id = index + 1;
  const expected = String(id).padStart(4, "0");
  if (match[1] !== expected) {
    return { error: `${filename}: expected sequence ${expected}` };
  }
  return { id, name: match[2] };
}
