import { deepStrictEqual, ok, strictEqual } from "node:assert/strict";
import type { IncomingMessage } from "node:http";
import { vi } from "vitest";
import { object, store } from "../../../packages/services/test/r2-store";

const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
const bytes = Buffer.from(png, "base64");

// Only the origin is translated to loopback. The SDK must replay the ticket's
// exact signed path, query and headers without the API credential.
export function sdkMedia() {
  const storage = store("integration-account", true);
  let ticket:
    | { uploadUrl: string; bucketKey: string; mediaId: string }
    | undefined;
  let stagingKey = "";
  let puts = 0;
  return {
    png,
    async reserve(response: Response, origin: string) {
      if (!response.ok) {
        return response;
      }
      const records = (await response.json()) as NonNullable<typeof ticket>[];
      strictEqual(records.length, 1);
      strictEqual(ticket, undefined);
      ticket = records[0]!;
      const url = new URL(ticket.uploadUrl);
      strictEqual(
        url.origin,
        "https://integration-account.r2.cloudflarestorage.com"
      );
      ok(url.searchParams.get("X-Amz-Signature"));
      strictEqual(
        url.searchParams.get("X-Amz-SignedHeaders"),
        "content-length;content-type;host;if-none-match"
      );
      stagingKey = url.pathname.split("/").slice(2).join("/");
      strictEqual(stagingKey.startsWith("uploads/"), true);
      return Response.json([
        { ...ticket, uploadUrl: origin + url.pathname + url.search },
      ]);
    },
    async upload(req: IncomingMessage) {
      ok(ticket);
      const url = new URL(ticket.uploadUrl);
      strictEqual(req.url, url.pathname + url.search);
      strictEqual(req.headers.authorization, undefined);
      strictEqual(req.headers.cookie, undefined);
      strictEqual(req.headers["if-none-match"], "*");
      strictEqual(req.headers["content-type"], "image/png");
      strictEqual(req.headers["content-length"], String(bytes.length));
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(chunk);
      }
      const body = Buffer.concat(chunks);
      deepStrictEqual(body, bytes);
      puts++;
      strictEqual(puts, 1);
      storage.objects.set(stagingKey, object(new Uint8Array(body)));
    },
    async submit(run: () => Promise<string>) {
      const mock = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(storage.fetchMock);
      try {
        const result = await run();
        strictEqual(puts, 1);
        ok(ticket);
        strictEqual(ticket.mediaId, JSON.parse(result).mediaId);
        strictEqual(storage.objects.get(stagingKey)?.state, "retired");
        const final = storage.objects.get(ticket.bucketKey);
        strictEqual(final?.state, "sealed");
        deepStrictEqual(final?.body, new Uint8Array(bytes));
        return result;
      } finally {
        mock.mockRestore();
      }
    },
  };
}
