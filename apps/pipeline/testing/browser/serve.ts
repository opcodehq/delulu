// Builds and serves the real Worker in workerd with a throwaway database and a
// stand-in for Delulu. Nothing here can reach a real workspace.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { startDelulu } from "../../test/fake-delulu.ts";
import { CLERK_ISSUER, sideProject, studio } from "../../test/fake-session.ts";
import { appPort, deluluOrigin, deluluPort } from "./settings.ts";

const cache = ".cache/browser";
const state = `${cache}/state`;
const output = `${cache}/dist`;
const env = { ...process.env, PIPELINE_STATE: state };
rmSync(cache, { recursive: true, force: true });
mkdirSync(cache, { recursive: true });

const run = (command: string, args: string[]) => {
  const { status } = spawnSync(command, args, { stdio: "inherit", env });
  if (status !== 0) {
    process.exit(status ?? 1);
  }
};
run("wrangler", [
  "d1",
  "migrations",
  "apply",
  "delulu-pipeline",
  "--local",
  "--persist-to",
  state,
]);
run("vite", [
  "build",
  "--config",
  "testing/browser/vite.config.ts",
  "--outDir",
  output,
  "--logLevel",
  "warn",
]);
writeFileSync(
  `${output}/delulu_pipeline/.dev.vars`,
  [
    `DELULU_API_URL=${deluluOrigin}`,
    "DELULU_APP_URL=https://app.delulu.test",
    `CLERK_ISSUER=${CLERK_ISSUER}`,
    // Noor's workspace is left out.
    `PIPELINE_WORKSPACES=${studio},${sideProject}`,
  ].join("\n")
);

await startDelulu(deluluPort);
const server = spawn(
  "vite",
  [
    "preview",
    "--outDir",
    output,
    "--host",
    "127.0.0.1",
    "--port",
    String(appPort),
    "--strictPort",
  ],
  { stdio: "inherit", env }
);
const stop = () => server.kill();
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
server.on("exit", (code) => process.exit(code ?? 0));
