import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { Miniflare, Response as RuntimeResponse } from "miniflare";
import { expect, it } from "vitest";

interface StoredObject {
  body: string;
  etag: string;
  fingerprint?: string;
  state?: string;
}

const stored = (body: string): StoredObject => ({
  body,
  etag: `"${createHash("md5").update(body).digest("hex")}"`,
});

it("seals streamed uploads with an exact length in the Worker runtime", async () => {
  const directory = await mkdtemp(join(tmpdir(), "delulu-r2-runtime-"));
  const source = stored("verified upload contents");
  const objects = new Map<string, StoredObject>([["staging/opaque", source]]);
  const writes: { key: string; length: string | null; body: string }[] = [];
  let runtime: Miniflare | undefined;
  try {
    const scriptPath = join(directory, "worker.mjs");
    await build({
      stdin: {
        contents: `
          import { makeR2Http } from ${JSON.stringify(resolve(import.meta.dirname, "../../../packages/services/src/r2-http.ts"))};
          const store = makeR2Http({ accountId: "account", accessKeyId: "test-access",
            secretAccessKey: "test-secret", bucket: "assets",
            publicBaseUrl: "https://media.example.test" });
          export default { async fetch() {
            const result = await store.sealUpload({sourceKey: "staging/opaque",
              destinationKey: "media/opaque", expectedETag: ${JSON.stringify(source.etag)},
              expectedSize: ${Buffer.byteLength(source.body)}, contentType: "text/plain"});
            return Response.json({result, fixedLengthStream: typeof FixedLengthStream});
          }};
        `,
        resolveDir: resolve(import.meta.dirname, ".."),
        loader: "ts",
      },
      outfile: scriptPath,
      bundle: true,
      format: "esm",
      platform: "browser",
      target: "es2022",
      external: ["node:*"],
    });
    runtime = new Miniflare({
      modules: true,
      modulesRoot: directory,
      scriptPath,
      compatibilityDate: "2026-07-15",
      compatibilityFlags: ["nodejs_compat"],
      outboundService: async (request) => {
        const url = new URL(request.url);
        if (url.origin !== "https://account.r2.cloudflarestorage.com") {
          throw new Error("Unexpected outbound origin");
        }
        const key = url.pathname
          .split("/")
          .slice(2)
          .map(decodeURIComponent)
          .join("/");
        const current = objects.get(key);
        if (request.method === "HEAD" || request.method === "GET") {
          if (!current) {
            return new RuntimeResponse(null, { status: 404 });
          }
          if (
            request.headers.has("if-match") &&
            request.headers.get("if-match") !== current.etag
          ) {
            return new RuntimeResponse(null, { status: 412 });
          }
          return new RuntimeResponse(
            request.method === "HEAD" ? null : current.body,
            {
              headers: {
                "content-length": String(Buffer.byteLength(current.body)),
                "content-type": "text/plain",
                etag: current.etag,
                ...(current.fingerprint
                  ? { "x-amz-meta-upload-fingerprint": current.fingerprint }
                  : {}),
                ...(current.state
                  ? { "x-amz-meta-upload-state": current.state }
                  : {}),
              },
            }
          );
        }
        if (request.method !== "PUT") {
          throw new Error(`Unexpected storage method: ${request.method}`);
        }
        const body = await request.text();
        if (
          (request.headers.get("if-none-match") === "*" && current) ||
          (request.headers.has("if-match") &&
            request.headers.get("if-match") !== current?.etag)
        ) {
          return new RuntimeResponse(null, { status: 412 });
        }
        const length = request.headers.get("content-length");
        if (length !== String(Buffer.byteLength(body))) {
          return new RuntimeResponse("Incorrect content length", {
            status: 400,
          });
        }
        writes.push({ key, length, body });
        objects.set(key, {
          ...stored(body),
          fingerprint:
            request.headers.get("x-amz-meta-upload-fingerprint") ?? undefined,
          state: request.headers.get("x-amz-meta-upload-state") ?? undefined,
        });
        return new RuntimeResponse(null);
      },
    });
    const response = await runtime.dispatchFetch(
      "https://worker.example.test/seal"
    );
    const body = await response.text();
    expect(response.status, body).toBe(200);
    expect(JSON.parse(body)).toMatchObject({
      fixedLengthStream: "function",
      result: { size: Buffer.byteLength(source.body), uploadState: "sealed" },
    });
    expect(writes).toEqual([
      {
        key: "media/opaque",
        length: String(Buffer.byteLength(source.body)),
        body: source.body,
      },
      { key: "staging/opaque", length: "0", body: "" },
    ]);
    expect(objects.get("media/opaque")?.body).toBe(source.body);
    expect(objects.get("staging/opaque")).toMatchObject({
      body: "",
      state: "retired",
    });
  } finally {
    await runtime?.dispose();
    await rm(directory, { recursive: true, force: true });
  }
}, 30_000);
