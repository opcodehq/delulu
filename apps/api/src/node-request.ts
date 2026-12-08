import type { IncomingMessage } from "node:http";
import { Readable } from "node:stream";

export const toRequest = (request: IncomingMessage): Request => {
  const origin = `http://${request.headers.host ?? "localhost"}`;
  const method = request.method ?? "GET";
  const hasBody = method !== "GET" && method !== "HEAD";
  return new Request(new URL(request.url ?? "/", origin), {
    method,
    headers: request.headers as HeadersInit,
    body: hasBody ? Readable.toWeb(request) : undefined,
    // Node's fetch accepts its native web stream and requires duplex for it.
    duplex: hasBody ? "half" : undefined,
  } as RequestInit);
};
