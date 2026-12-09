import { createServer, request as httpRequest } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { toRequest } from "./node-request";

const servers: ReturnType<typeof createServer>[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
        })
    )
  );
});

const receive = async (method: string, chunks: readonly string[] = []) => {
  let resolveRequest!: (value: Request) => void;
  const received = new Promise<Request>((resolve) => {
    resolveRequest = resolve;
  });
  const server = createServer((incoming, response) => {
    resolveRequest(toRequest(incoming));
    incoming.on("end", () => response.end());
    if (method === "GET" || method === "HEAD") {
      incoming.resume();
    }
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Expected local HTTP server address");
  }
  const request = httpRequest({
    host: "127.0.0.1",
    port: address.port,
    method,
    path: "/v1/posts?limit=2",
    headers: { "content-type": "application/json", "x-test": "preserved" },
  });
  request.on("response", (response) => response.resume());
  for (const chunk of chunks) {
    request.write(chunk);
  }
  request.end();
  return received;
};

describe("Node request adapter", () => {
  it("streams a chunked JSON request with its URL, method and headers", async () => {
    const request = await receive("POST", ['{"title":', '"A draft"}']);
    expect(request.method).toBe("POST");
    expect(new URL(request.url).pathname).toBe("/v1/posts");
    expect(new URL(request.url).search).toBe("?limit=2");
    expect(request.headers.get("x-test")).toBe("preserved");
    expect(await request.json()).toEqual({ title: "A draft" });
  });

  it.each(["GET", "HEAD"])("omits the body for %s", async (method) => {
    const request = await receive(method);
    expect(request.method).toBe(method);
    expect(request.body).toBeNull();
  });
});
