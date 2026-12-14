import { execFile } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { promisify } from "node:util";
import { sdkMedia } from "./sdk-media";

// Only the scoped test token reaches the consumer. No Clerk, database or
// provider credentials are inherited by the external process.
export type Get = (path: string, token?: string) => Promise<Response>;
type Post = (path: string, body: unknown, token?: string) => Promise<Response>;
export async function runConsumer(input: {
  get: Get;
  post?: Post;
  workspaceId: string;
  token: string;
  installed: string;
  command: string;
  args: string[];
  submission?: string;
  media?: ReturnType<typeof sdkMedia>;
  truncateCompletion?: boolean;
  cliHome?: string;
}) {
  const { get, post, workspaceId, token, installed, media } = input;
  let origin: string;
  const server = createServer(async (req, res) => {
    try {
      if (media && req.method === "PUT") {
        await media.upload(req);
        res.writeHead(200).end();
        return;
      }
      if (
        (req.method !== "GET" && !(post && req.method === "POST")) ||
        !req.url?.startsWith("/v1/workspaces/") ||
        req.headers.authorization !== "Bearer " + token
      ) {
        res.writeHead(400).end();
        return;
      }
      let response: Response;
      if (post && req.method === "POST") {
        let body = "";
        for await (const chunk of req) {
          body += chunk;
        }
        response = await post(req.url, JSON.parse(body), token);
        if (media && req.url.endsWith("/media/uploads")) {
          response = await media.reserve(response, origin);
        }
      } else {
        response = await get(req.url, token);
      }
      if (
        input.truncateCompletion &&
        req.url.endsWith("/media/complete") &&
        response.ok
      ) {
        // The API has committed. Deliver only the opening byte of the JSON array.
        const body = await response.text();
        res
          .writeHead(response.status, { "content-type": "application/json" })
          .end(body.slice(0, 1));
        return;
      }
      res.writeHead(response.status, { "content-type": "application/json" });
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      res.writeHead(500).end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("Missing local test address");
    }
    origin = "http://127.0.0.1:" + address.port;
    const { stdout } = await promisify(execFile)(input.command, input.args, {
      cwd: installed,
      env: {
        PATH: process.env.PATH,
        ...(input.cliHome
          ? {
              HOME: input.cliHome,
              DELULU_API_URL: origin,
              DELULU_TELEMETRY_DISABLED: "1",
            }
          : {}),
        SUBMISSION: input.submission,
        SDK: installed,
        ORIGIN: origin,
        PNG: media?.png,
        WORKSPACE: workspaceId,
        KEY: token,
      },
      timeout: 10_000,
    });
    return stdout.trim();
  } finally {
    server.close();
    await once(server, "close");
  }
}

export function installedPostClient(
  get: Get,
  post: Post,
  workspaceId: string,
  language: "JavaScript" | "Python",
  installed: string
) {
  const python = language === "Python";
  return (
    token: string,
    action: "recover" | "submit" | "approve" | "target" | "receipt",
    submission?: string
  ) => {
    const media =
      action === "submit" || action === "recover" ? sdkMedia() : undefined;
    const run = () =>
      runConsumer({
        media,
        truncateCompletion: action === "recover",
        get,
        post,
        workspaceId,
        installed,
        token,
        submission,
        command: python ? "python3" : process.execPath,
        args: python
          ? ["-I", "reviewed_post.py", action]
          : ["reviewed-post.mjs", action],
      });
    return media ? media.submit(run) : run();
  };
}
