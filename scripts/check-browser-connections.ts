import { relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";

const root = resolve(import.meta.dirname, "..");
const connectionsSource = resolve(root, "packages/connections/src");
const catalogModule = /^platforms\/[^/]+\/(?:meta|rules|constants)\.ts$/;
const allowedWorkspacePackages = new Set(["core", "connections"]);

/** Check the real browser bundle graph after TypeScript-only imports are erased. */
export function findBrowserConnectionViolations(entry: string): string[] {
  const bundle = buildSync({
    absWorkingDir: root,
    entryPoints: [entry],
    bundle: true,
    platform: "browser",
    format: "esm",
    write: false,
    metafile: true,
    logLevel: "silent",
  });
  return Object.keys(bundle.metafile.inputs).filter((input) => {
    const workspacePath = relative(
      resolve(root, "packages"),
      resolve(root, input)
    ).replaceAll("\\", "/");
    if (
      !(
        workspacePath.startsWith("../") ||
        allowedWorkspacePackages.has(workspacePath.split("/")[0])
      )
    ) {
      return true;
    }
    const name = relative(connectionsSource, resolve(root, input)).replaceAll(
      "\\",
      "/"
    );
    return !(
      name.startsWith("../") ||
      name === "catalog.ts" ||
      catalogModule.test(name)
    );
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const violations = findBrowserConnectionViolations(
    resolve(root, "apps/app/features/publishing/platform-rules.ts")
  );
  if (violations.length) {
    console.error(
      "Browser platform rules imported connection runtime code:",
      violations
    );
    process.exitCode = 1;
  } else {
    console.log(
      "Browser platform rules use only the connection metadata catalog."
    );
  }
}
