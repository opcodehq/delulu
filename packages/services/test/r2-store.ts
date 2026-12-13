import { createHash } from "node:crypto";
import { vi } from "vitest";
export interface Stored {
  body: string | Uint8Array<ArrayBuffer>;
  contentType: string;
  etag: string;
  fingerprint?: string;
  state?: string;
}
export const object = (
  body: Stored["body"],
  contentType = "image/png"
): Stored => ({
  body,
  contentType,
  etag: `"${createHash("md5").update(body).digest("hex")}"`,
});
const decodeKey = (url: URL) =>
  url.pathname.split("/").slice(2).map(decodeURIComponent).join("/");
/** Scripted S3 boundary: unknown methods fail, and conditional writes are atomic. */
export const store = (account = "account", binary = false) => {
  const objects = new Map<string, Stored>();
  const calls: { key: string; method: string; headers: Headers }[] = [];
  const fetchMock = vi.fn(
    async (
      raw: string | URL | Request,
      init?: RequestInit
    ): Promise<Response> => {
      const url = new URL(raw instanceof Request ? raw.url : String(raw));
      if (
        url.origin !== `https://${account}.r2.cloudflarestorage.com` ||
        init?.redirect !== "manual"
      ) {
        throw new Error("Unexpected object storage origin or redirect policy");
      }
      const key = decodeKey(url);
      const method = init?.method ?? "GET";
      const headers = new Headers(init?.headers);
      calls.push({ key, method, headers });
      const current = objects.get(key);
      if (method === "HEAD" || method === "GET") {
        if (!current) {
          return new Response(null, { status: 404 });
        }
        if (
          headers.has("if-match") &&
          headers.get("if-match") !== current.etag
        ) {
          return new Response(null, { status: 412 });
        }
        return new Response(method === "HEAD" ? null : current.body, {
          headers: {
            "content-length": String(Buffer.byteLength(current.body)),
            "content-type": current.contentType,
            etag: current.etag,
            ...(current.fingerprint
              ? { "x-amz-meta-upload-fingerprint": current.fingerprint }
              : {}),
            ...(current.state
              ? { "x-amz-meta-upload-state": current.state }
              : {}),
          },
        });
      }
      if (method === "PUT") {
        const body =
          init?.body instanceof ReadableStream
            ? binary
              ? new Uint8Array(await new Response(init.body).arrayBuffer())
              : await new Response(init.body).text()
            : String(init?.body ?? "");
        const committed = objects.get(key);
        if (headers.get("if-none-match") === "*" && committed) {
          return new Response(null, { status: 412 });
        }
        if (
          headers.has("if-match") &&
          (!committed || committed.etag !== headers.get("if-match"))
        ) {
          return new Response(null, { status: 412 });
        }
        objects.set(key, {
          ...object(
            body,
            headers.get("content-type") ?? "application/octet-stream"
          ),
          state: headers.get("x-amz-meta-upload-state") ?? undefined,
          fingerprint:
            headers.get("x-amz-meta-upload-fingerprint") ?? undefined,
        });
        return new Response(null);
      }
      if (method === "DELETE") {
        objects.delete(key);
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unhandled storage fixture: ${method}`);
    }
  );

  return { objects, calls, fetchMock };
};
