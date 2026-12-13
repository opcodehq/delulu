import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import test from "node:test";
import { findBrowserConnectionViolations } from "./check-browser-connections";

const root = resolve(import.meta.dirname, "..");
const fixture = (source: string, check: (entry: string) => void) => {
  const directory = mkdtempSync(resolve(tmpdir(), "browser-catalog-boundary-"));
  try {
    const entry = resolve(directory, "entry.ts");
    writeFileSync(entry, source);
    check(entry);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
};

test("the actual composer rules bundle imports no connection authorization or query runtime", () => {
  assert.deepEqual(
    findBrowserConnectionViolations(
      resolve(root, "apps/app/features/publishing/platform-rules.ts")
    ),
    []
  );
});

test("importing rules through the full connection entrypoint fails the browser boundary", () => {
  fixture(
    `export { getAllMediaRules } from ${JSON.stringify(resolve(root, "packages/connections/src/index.ts"))};`,
    (entry) => {
      const violations = findBrowserConnectionViolations(entry);
      assert.ok(violations.some((file) => file.endsWith("/registry.ts")));
      assert.ok(violations.some((file) => file.endsWith("/auth.ts")));
      assert.ok(violations.some((file) => file.endsWith("/queries.ts")));
    }
  );
});

test("type-only connection imports do not pull their runtime into the catalog", () => {
  fixture(
    `import type { PlatformConnection } from ${JSON.stringify(resolve(root, "packages/connections/src/types.ts"))};
     export type Connection = PlatformConnection;
     export { listConnectionMetadata } from ${JSON.stringify(resolve(root, "packages/connections/src/catalog.ts"))};`,
    (entry) => assert.deepEqual(findBrowserConnectionViolations(entry), [])
  );
});

test("an unrelated workspace import cannot bypass the catalog boundary", () => {
  fixture(
    `export { listConnectionMetadata } from ${JSON.stringify(resolve(root, "packages/connections/src/catalog.ts"))};
     export { workspaceKeys } from ${JSON.stringify(resolve(root, "packages/client/src/keys.ts"))};`,
    (entry) => {
      const violations = findBrowserConnectionViolations(entry);
      assert.ok(
        violations.some((file) => file.endsWith("/client/src/keys.ts"))
      );
    }
  );
});
