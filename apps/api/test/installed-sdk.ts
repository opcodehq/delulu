import { execFile } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { promisify } from "node:util";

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
}) {
  const { get, post, workspaceId, token, installed } = input;
  const server = createServer(async (req, res) => {
    try {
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
      } else {
        response = await get(req.url, token);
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
    const { stdout } = await promisify(execFile)(input.command, input.args, {
      cwd: installed,
      env: {
        PATH: process.env.PATH,
        SUBMISSION: input.submission,
        SDK: installed,
        ORIGIN: "http://127.0.0.1:" + address.port,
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

export async function verifyReviewedPost(
  get: Get,
  post: Post,
  workspaceId: string,
  author: string,
  reviewer: string
) {
  const installed = process.env.DELULU_TEST_JS_SDK;
  if (!installed) {
    throw new Error("Missing JS test installation");
  }
  const input = {
    get,
    post,
    workspaceId,
    installed,
    command: process.execPath,
    args: ["reviewed-post.mjs"],
  };
  const submission = await runConsumer({ ...input, token: author });
  return JSON.parse(
    await runConsumer({ ...input, token: reviewer, submission })
  );
}
