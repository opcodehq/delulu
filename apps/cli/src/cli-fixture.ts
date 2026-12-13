import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type RequestListener } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

export type CliRunner = (...args: string[]) => Promise<{ stdout: string }>;

export function withCliApi(
  handler: RequestListener,
  check: (run: CliRunner, home: string, baseUrl: string) => Promise<void>,
  stdin: (args: string[]) => string = () => ""
) {
  return withCliServer(
    (req, res) => {
      // Local port probes must never receive fixture data or count as CLI calls.
      if (req.headers.authorization !== "Bearer fixture") {
        res.writeHead(401).end();
        return;
      }
      handler(req, res);
    },
    check,
    stdin
  );
}

export async function withCliServer(
  handler: RequestListener,
  check: (run: CliRunner, home: string, baseUrl: string) => Promise<void>,
  stdin: (args: string[]) => string = () => ""
) {
  const server = createServer(handler);
  const home = await mkdtemp(join(tmpdir(), "delulu-cli-"));
  try {
    const dir = join(home, ".config", "delulu");
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, "credentials.json"),
      JSON.stringify({ accessToken: "fixture" })
    );
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("Missing local listener");
    }
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const run = (...extra: string[]) => {
      const result = promisify(execFile)(
        process.execPath,
        [
          resolve(import.meta.dirname, "../dist/index.js"),
          "--api-url",
          baseUrl,
          "--json",
          "--workspace",
          "ws",
          ...extra,
        ],
        {
          env: { ...process.env, HOME: home, DELULU_TELEMETRY_DISABLED: "1" },
          timeout: 5000,
        }
      );

      result.child.stdin?.end(stdin(extra));
      return result;
    };
    await check(run, home, baseUrl);
  } finally {
    server.close();
    await rm(home, { recursive: true, force: true });
  }
}
