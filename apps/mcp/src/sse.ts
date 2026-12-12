import { timingSafeEqual } from "node:crypto";
import { createServer as createHttpServer } from "node:http";
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";
import { createServer } from "./server.js";

export function createSseServer(apiUrl: string, apiKey: string) {
  const expected = Buffer.from(`Bearer ${apiKey}`);
  const sessions = new Map<string, SSEServerTransport>();

  return createHttpServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/health") {
      res.end("ok");
      return;
    }
    const authorization = Buffer.from(req.headers.authorization ?? "");
    if (
      authorization.length !== expected.length ||
      !timingSafeEqual(authorization, expected)
    ) {
      res.writeHead(401, { "WWW-Authenticate": "Bearer" }).end();
      return;
    }
    try {
      if (req.method === "GET" && req.url === "/sse") {
        const transport = new SSEServerTransport("/messages", res);
        sessions.set(transport.sessionId, transport);
        res.once("close", () => {
          sessions.delete(transport.sessionId);
        });
        await createServer(apiUrl, apiKey).connect(transport);
        return;
      }
      if (req.method === "POST" && req.url?.startsWith("/messages?")) {
        const ids = new URL(req.url, "http://localhost").searchParams.getAll(
          "sessionId"
        );
        const transport = ids.length === 1 ? sessions.get(ids[0]) : undefined;
        if (transport) {
          await transport.handlePostMessage(req, res);
          return;
        }
      }
      res.writeHead(404).end();
    } catch {
      if (res.headersSent) {
        res.destroy();
      } else {
        res.writeHead(500).end();
      }
    }
  });
}
