import { execFile } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { promisify } from "node:util";

// The Python process receives only the temporary workspace credential and the
// installed wheel path. It never gets the test Clerk session or database URL.
export async function verifyPythonAccess(
  get: (path: string, token?: string) => Promise<Response>,
  workspaceId: string,
  token: string
) {
  const installed = process.env.DELULU_TEST_PYTHON_SDK;
  if (!installed) {
    throw new Error("Missing Python test installation");
  }
  const server = createServer(async (req, res) => {
    try {
      if (
        req.method !== "GET" ||
        !req.url?.startsWith("/v1/workspaces/") ||
        req.headers.authorization !== "Bearer " + token
      ) {
        res.writeHead(400).end();
        return;
      }
      const response = await get(req.url, token);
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
    const { stdout } = await promisify(execFile)(
      "python3",
      [
        "-I",
        "-c",
        `
import os, sys
sys.path.insert(0, os.environ["SDK"])
from delulu_sdk import Client, ApiError
client = Client(os.environ["ORIGIN"], token=os.environ["KEY"])
workspace = os.environ["WORKSPACE"]
page = client.connections_list(workspace_id=workspace, limit="1")
assert page["data"] == []
sites = client.channel_destinations_list(workspace_id=workspace)
assert sites["destinations"] == [] and sites["connections"] == []
for read in [client.posts_list, client.channel_messages_list]:
    try:
        read(workspace_id=workspace)
    except ApiError as error:
        assert error.status == 403, error.status
    else:
        raise AssertionError(f"The accounts-only key could use {read.__name__}")
print("verified")
`,
      ],
      {
        cwd: installed,
        env: {
          PATH: process.env.PATH,
          SDK: installed,
          ORIGIN: "http://127.0.0.1:" + address.port,
          WORKSPACE: workspaceId,
          KEY: token,
        },
        timeout: 10_000,
      }
    );
    return stdout.trim();
  } finally {
    server.close();
    await once(server, "close");
  }
}
