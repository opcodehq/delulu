import { once } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createSseServer } from "./sse.js";

const headers = {
  authorization: "Bearer test-key",
  "content-type": "application/json",
};
let server: ReturnType<typeof createSseServer>;
let base: string;
beforeEach(async () => {
  server = createSseServer("http://127.0.0.1:1", "test-key");
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Missing address");
  }
  base = "http://127.0.0.1:" + address.port;
});
afterEach(() => {
  vi.unstubAllGlobals();
  server.closeAllConnections();
  server.close();
});

async function openStream() {
  const response = await fetch(base + "/sse", {
    headers,
    signal: AbortSignal.timeout(4000),
  });
  if (!response.ok) {
    throw new Error(`Stream failed with ${response.status}`);
  }
  const reader = response.body
    ?.pipeThrough(new TextDecoderStream())
    .getReader();
  if (!reader) {
    throw new Error("Missing stream");
  }
  let buffer = "";
  async function next() {
    while (!buffer.includes("\n\n")) {
      const chunk = await reader.read();
      if (chunk.done) {
        throw new Error("Early close");
      }
      buffer += chunk.value;
    }
    const end = buffer.indexOf("\n\n");
    const event = buffer.slice(0, end);
    buffer = buffer.slice(end + 2);
    return event.split("data: ")[1];
  }
  return { endpoint: await next(), next, close: () => reader.cancel() };
}

async function ping(endpoint: string, id: number, auth = headers) {
  const response = await fetch(base + endpoint, {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ jsonrpc: "2.0", id, method: "ping" }),
  });
  await response.text();
  return response.status;
}

it("routes simultaneous clients and discards closed sessions", async () => {
  const first = await openStream();
  const second = await openStream();
  expect(first.endpoint).not.toBe(second.endpoint);
  expect(await ping(first.endpoint, 1)).toBe(202);
  expect(await ping(second.endpoint, 2)).toBe(202);
  expect(JSON.parse(await first.next())).toEqual({
    jsonrpc: "2.0",
    id: 1,
    result: {},
  });
  expect(JSON.parse(await second.next())).toEqual({
    jsonrpc: "2.0",
    id: 2,
    result: {},
  });
  await first.close();
  await expect.poll(() => ping(first.endpoint, 3)).toBe(404);
  const replacement = await openStream();
  expect(replacement.endpoint).not.toBe(first.endpoint);
  expect(await ping(second.endpoint, 4)).toBe(202);
  expect(JSON.parse(await second.next()).id).toBe(4);
});

it("rejects unauthenticated connections and invalid session routing", async () => {
  const response = await fetch(base + "/sse");
  await response.body?.cancel();
  expect(response.status).toBe(401);
  const stream = await openStream();
  expect(
    await ping(stream.endpoint, 1, {
      ...headers,
      authorization: "Bearer wrong",
    })
  ).toBe(401);
  expect(await ping("/messages", 2)).toBe(404);
  expect(await ping("/messages?sessionId=unknown", 3)).toBe(404);
  expect(await ping(stream.endpoint + "&sessionId=other", 4)).toBe(404);
});

it.each([
  "disconnect",
  "cancel",
])("stops only the caller's downstream request on %s", async (mode) => {
  const first = await openStream();
  const second = await openStream();
  const realFetch = globalThis.fetch;
  const pending = new Map<string, AbortSignal>();
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    if (url.origin === base) {
      return realFetch(req);
    }
    pending.set(url.pathname, req.signal);
    return new Promise<Response>((_, reject) => {
      req.signal.addEventListener("abort", () => reject(req.signal.reason), {
        once: true,
      });
    });
  });
  const send = async (endpoint: string, payload: object) => {
    const response = await fetch(base + endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", ...payload }),
    });
    await response.text();
    expect(response.status).toBe(202);
  };
  for (const [stream, workspaceId] of [
    [first, "workspace_a"],
    [second, "workspace_b"],
  ] as const) {
    await send(stream.endpoint, {
      id: 7,
      method: "tools/call",
      params: { name: "list_accounts", arguments: { workspaceId } },
    });
  }
  const aborted = (workspace: string) =>
    pending.get("/v1/workspaces/" + workspace + "/connections")?.aborted;
  await expect
    .poll(() => [aborted("workspace_a"), aborted("workspace_b")])
    .toEqual([false, false]);
  if (mode === "disconnect") {
    await first.close();
  } else {
    await send(first.endpoint, {
      method: "notifications/cancelled",
      params: { requestId: 7 },
    });
  }
  await expect.poll(() => aborted("workspace_a")).toBe(true);
  expect(aborted("workspace_b")).toBe(false);
  await second.close();
  await expect.poll(() => aborted("workspace_b")).toBe(true);
});
