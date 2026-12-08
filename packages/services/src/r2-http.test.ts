import { createHash, createHmac } from "node:crypto";
import { Effect, Layer } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { R2Config, R2Service } from "./r2";
import { makeR2Http, type R2SealInput } from "./r2-http";

const config = {
  accountId: "account",
  accessKeyId: "test-access",
  secretAccessKey: "test-secret",
  bucket: "assets",
  publicBaseUrl: "https://media.example.test",
};
interface Stored {
  body: string;
  contentType: string;
  etag: string;
  fingerprint?: string;
  state?: string;
}
const object = (body: string, contentType = "image/png"): Stored => ({
  body,
  contentType,
  etag: `"${createHash("md5").update(body).digest("hex")}"`,
});
const decodeKey = (url: URL) =>
  url.pathname.split("/").slice(2).map(decodeURIComponent).join("/");
const sourceKey = "workspace/upload/opaque-id";
const destinationKey = "workspace/media/opaque-id";
const input = (value: Stored): R2SealInput => ({
  sourceKey,
  destinationKey,
  expectedETag: value.etag,
  expectedSize: Buffer.byteLength(value.body),
  contentType: value.contentType,
});

/** Scripted S3 boundary: unknown methods fail, and conditional writes are atomic. */
const store = () => {
  const objects = new Map<string, Stored>();
  const calls: { key: string; method: string; headers: Headers }[] = [];
  const fetchMock = vi.fn(
    async (
      raw: string | URL | Request,
      init?: RequestInit
    ): Promise<Response> => {
      const url = new URL(raw instanceof Request ? raw.url : String(raw));
      if (
        url.origin !== "https://account.r2.cloudflarestorage.com" ||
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
            ? await new Response(init.body).text()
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
  vi.stubGlobal("fetch", fetchMock);
  return { objects, calls, fetchMock };
};
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("guarded object upload transport", () => {
  it("rejects storage redirects without contacting their destination", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        Response.redirect("https://unexpected.example.test/object", 307)
      );
    vi.stubGlobal("fetch", fetchMock);
    await expect(makeR2Http(config).head(sourceKey)).rejects.toThrow(
      "redirects"
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ redirect: "manual" });
  });

  it.each([
    "short",
    "too many bytes",
  ])("aborts a source whose actual body is %s despite matching metadata", async (body) => {
    const fixture = store();
    const source = object("original");
    fixture.objects.set(sourceKey, source);
    const normal = fixture.fetchMock.getMockImplementation()!;
    fixture.fetchMock.mockImplementation(async (raw, init) => {
      const response = await normal(raw, init);
      return init?.method === "GET"
        ? new Response(body, { headers: response.headers })
        : response;
    });
    await expect(
      makeR2Http(config).sealUpload(input(source))
    ).rejects.toThrow();
    expect(fixture.objects.has(destinationKey)).toBe(false);
    expect(fixture.objects.get(sourceKey)?.body).toBe("original");
  });

  it("uses the Workers fixed-length stream and verifies a correct SHA-256", async () => {
    const fixture = store();
    const source = object("original");
    fixture.objects.set(sourceKey, source);
    const lengths: number[] = [];
    vi.stubGlobal(
      "FixedLengthStream",
      class extends TransformStream<Uint8Array, Uint8Array> {
        constructor(length: number) {
          super();
          lengths.push(length);
        }
      }
    );
    const expectedSha256 = createHash("sha256")
      .update(source.body)
      .digest("hex");
    await expect(
      makeR2Http(config).sealUpload({ ...input(source), expectedSha256 })
    ).resolves.toMatchObject({ size: 8 });
    expect(lengths).toEqual([8]);
    expect(fixture.objects.get(destinationKey)?.body).toBe("original");
  });

  it("rejects unconfigured storage before signing or sending a request", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      makeR2Http({ ...config, accessKeyId: "" }).presign("PUT", sourceKey)
    ).rejects.toThrow("not configured");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a purge fence defeats a sealing PUT that was already in flight", async () => {
    const fixture = store();
    const source = object("original");
    fixture.objects.set(sourceKey, source);
    const normal = fixture.fetchMock.getMockImplementation()!;
    let arrived!: () => void;
    let release!: () => void;
    const entered = new Promise<void>((resolve) => {
      arrived = resolve;
    });
    const resume = new Promise<void>((resolve) => {
      release = resolve;
    });
    fixture.fetchMock.mockImplementation(async (raw, init) => {
      if (
        new Headers(init?.headers).get("x-amz-meta-upload-state") === "sealed"
      ) {
        const body = await new Response(init?.body).text();
        arrived();
        await resume;
        return normal(raw, { ...init, body });
      }
      return normal(raw, init);
    });
    const client = makeR2Http(config);
    const sealing = client.sealUpload(input(source));
    await entered;
    await client.retireUpload(destinationKey);
    await client.retireUpload(sourceKey);
    release();
    await expect(sealing).rejects.toThrow("does not match");
    expect(fixture.objects.get(destinationKey)).toMatchObject({
      body: "",
      state: "retired",
    });
    expect(fixture.objects.get(sourceKey)).toMatchObject({
      body: "",
      state: "retired",
    });
  });

  it("converges concurrent sealing of the same pinned upload without reopening staging", async () => {
    const fixture = store();
    const source = object("original");
    fixture.objects.set(sourceKey, source);
    const client = makeR2Http(config);
    const results = await Promise.allSettled([
      client.sealUpload(input(source)),
      client.sealUpload(input(source)),
    ]);
    expect(results.some((result) => result.status === "fulfilled")).toBe(true);
    for (const result of results) {
      if (result.status === "rejected") {
        await expect(client.sealUpload(input(source))).resolves.toMatchObject({
          size: 8,
        });
      }
    }
    expect(fixture.objects.get(destinationKey)?.body).toBe("original");
    expect(fixture.objects.get(sourceKey)).toMatchObject({
      body: "",
      state: "retired",
    });
  });

  it("cannot retire an unconfirmed failed write as though it released storage", async () => {
    const fixture = store();
    fixture.objects.set(sourceKey, object("payload"));
    const normal = fixture.fetchMock.getMockImplementation()!;
    fixture.fetchMock.mockImplementation(async (...args) =>
      args[1]?.method === "PUT"
        ? new Response(null, { status: 412 })
        : normal(...args)
    );
    await expect(makeR2Http(config).retireUpload(sourceKey)).rejects.toThrow(
      "could not be verified"
    );
    expect(fixture.objects.get(sourceKey)?.body).toBe("payload");
  });

  it("binds single-write, content type and exact length into the upload signature", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-08T12:00:00.000Z"));
    const client = makeR2Http(config);
    const result = await client.presignVerifiedPut("workspace/a +b!'().png", {
      contentType: "image/png",
      sizeBytes: 5,
    });
    const url = new URL(result.url);
    expect(url.pathname).toBe("/assets/workspace/a%20%2Bb%21%27%28%29.png");
    expect(url.searchParams.get("X-Amz-SignedHeaders")).toBe(
      "content-length;content-type;host;if-none-match"
    );
    expect(result.headers).toEqual({
      "content-type": "image/png",
      "content-length": "5",
      "if-none-match": "*",
    });
    expect(result.expiresAt).toBe("2026-12-08T13:00:00.000Z");
    // Verify the signature with Node crypto against an independently assembled request.
    const query = url.search.slice(1).split("&X-Amz-Signature=")[0]!;
    const canonical = [
      "PUT",
      url.pathname,
      query,
      "content-length:5\ncontent-type:image/png\nhost:account.r2.cloudflarestorage.com\nif-none-match:*\n",
      "content-length;content-type;host;if-none-match",
      "UNSIGNED-PAYLOAD",
    ].join("\n");
    const digest = createHash("sha256").update(canonical).digest("hex");
    let key: Uint8Array = Buffer.from(`AWS4${config.secretAccessKey}`);
    for (const part of ["20261208", "auto", "s3", "aws4_request"]) {
      key = createHmac("sha256", key).update(part).digest();
    }
    const expected = createHmac("sha256", key)
      .update(
        `AWS4-HMAC-SHA256\n20261208T120000Z\n20261208/auto/s3/aws4_request\n${digest}`
      )
      .digest("hex");
    expect(url.searchParams.get("X-Amz-Signature")).toBe(expected);
  });

  it.each([
    -1,
    1.5,
    Number.MAX_SAFE_INTEGER + 1,
    Number.NaN,
  ])("rejects invalid declared byte count %s", async (sizeBytes) => {
    await expect(
      makeR2Http(config).presignVerifiedPut(sourceKey, {
        contentType: "image/png",
        sizeBytes,
      })
    ).rejects.toThrow();
  });
  it.each([
    "../other/file",
    "folder/../file",
    "/other/file",
    "folder/./file",
    "file\nname",
  ])("rejects ambiguous object key %s", async (key) => {
    await expect(makeR2Http(config).presign("PUT", key)).rejects.toThrow();
  });

  it("copies only the pinned source and retires its payload without reopening the upload key", async () => {
    const fixture = store();
    const source = object("original");
    fixture.objects.set(sourceKey, source);
    const result = await makeR2Http(config).sealUpload(input(source));
    expect(result.size).toBe(8);
    expect(result.uploadState).toBe("sealed");
    expect(fixture.objects.get(destinationKey)?.body).toBe("original");
    expect(fixture.objects.get(sourceKey)).toMatchObject({
      body: "",
      state: "retired",
    });
    const read = fixture.calls.find(
      (call) => call.method === "GET" && call.key === sourceKey
    )!;
    const write = fixture.calls.find(
      (call) => call.method === "PUT" && call.key === destinationKey
    )!;
    expect(read.headers.get("if-match")).toBe(source.etag);
    expect(write.headers.get("if-none-match")).toBe("*");
    expect(write.headers.get("content-length")).toBe("8");
    expect(fixture.calls.some((call) => call.method === "DELETE")).toBe(false);
  });

  it("recovers a lost copy response using final metadata without copying or charging again", async () => {
    const fixture = store();
    const source = object("original");
    fixture.objects.set(sourceKey, source);
    const normal = fixture.fetchMock.getMockImplementation()!;
    let loseResponse = true;
    fixture.fetchMock.mockImplementation(async (...args) => {
      const response = await normal(...args);
      if (
        new Headers(args[1]?.headers).get("x-amz-meta-upload-state") ===
          "sealed" &&
        loseResponse
      ) {
        loseResponse = false;
        throw new Error("Connection closed after copy");
      }
      return response;
    });
    const client = makeR2Http(config);
    await expect(client.sealUpload(input(source))).rejects.toThrow(
      "Connection closed"
    );
    await expect(client.sealUpload(input(source))).resolves.toMatchObject({
      size: 8,
      uploadState: "sealed",
    });
    expect(
      fixture.calls.filter(
        (call) => call.method === "PUT" && call.key === destinationKey
      )
    ).toHaveLength(1);
  });

  it("retains the final object when retirement acknowledgement is lost and resumes safely", async () => {
    const fixture = store();
    const source = object("original");
    fixture.objects.set(sourceKey, source);
    const normal = fixture.fetchMock.getMockImplementation()!;
    let loseResponse = true;
    fixture.fetchMock.mockImplementation(async (...args) => {
      const response = await normal(...args);
      if (
        new Headers(args[1]?.headers).get("x-amz-meta-upload-state") ===
          "retired" &&
        loseResponse
      ) {
        loseResponse = false;
        throw new Error("Lost retirement response");
      }
      return response;
    });
    const client = makeR2Http(config);
    await expect(client.sealUpload(input(source))).rejects.toThrow(
      "Lost retirement"
    );
    await expect(client.sealUpload(input(source))).resolves.toMatchObject({
      size: 8,
    });
    expect(
      fixture.calls.filter(
        (call) => call.method === "PUT" && call.key === sourceKey
      )
    ).toHaveLength(1);
  });

  it("rejects a source changed between inspection and copy without retiring it", async () => {
    const fixture = store();
    const source = object("original");
    fixture.objects.set(sourceKey, source);
    const normal = fixture.fetchMock.getMockImplementation()!;
    fixture.fetchMock.mockImplementation(async (...args) => {
      if (args[1]?.method === "GET") {
        fixture.objects.set(sourceKey, object("changed"));
      }
      return normal(...args);
    });
    await expect(makeR2Http(config).sealUpload(input(source))).rejects.toThrow(
      "uploaded object changed"
    );
    expect(fixture.objects.has(destinationKey)).toBe(false);
    expect(fixture.objects.get(sourceKey)?.body).toBe("changed");
  });

  it("does not treat HTTP 200 with an embedded copy error as a sealed asset", async () => {
    const fixture = store();
    const source = object("original");
    fixture.objects.set(sourceKey, source);
    const normal = fixture.fetchMock.getMockImplementation()!;
    fixture.fetchMock.mockImplementation(async (...args) => {
      if (
        new Headers(args[1]?.headers).get("x-amz-meta-upload-state") ===
        "sealed"
      ) {
        await new Response(args[1]?.body).arrayBuffer();
        return new Response("<Error><Code>InternalError</Code></Error>");
      }
      return normal(...args);
    });
    await expect(makeR2Http(config).sealUpload(input(source))).rejects.toThrow(
      "unavailable"
    );
    expect(fixture.objects.get(sourceKey)?.body).toBe("original");
  });

  it("never overwrites an existing destination with a different upload identity", async () => {
    const fixture = store();
    const source = object("original");
    fixture.objects.set(sourceKey, source);
    fixture.objects.set(destinationKey, object("other payload"));
    await expect(makeR2Http(config).sealUpload(input(source))).rejects.toThrow(
      "does not match"
    );
    expect(fixture.calls.some((call) => call.method === "PUT")).toBe(false);
    expect(fixture.objects.get(destinationKey)?.body).toBe("other payload");
  });

  it("verifies the final SHA-256 before releasing staged bytes", async () => {
    const fixture = store();
    const source = object("original");
    fixture.objects.set(sourceKey, source);
    await expect(
      makeR2Http(config).sealUpload({
        ...input(source),
        expectedSha256: "0".repeat(64),
      })
    ).rejects.toThrow("integrity");
    expect(fixture.objects.get(sourceKey)?.body).toBe("original");
    expect(
      fixture.calls
        .find((call) => call.method === "GET")
        ?.headers.get("if-match")
    ).toBe(fixture.objects.get(destinationKey)?.etag);
  });

  it("retirement creates a zero-byte fence when an upload has not committed yet", async () => {
    const fixture = store();
    await makeR2Http(config).retireUpload(sourceKey);
    expect(fixture.objects.get(sourceKey)).toMatchObject({
      body: "",
      state: "retired",
    });
    const write = fixture.calls.find((call) => call.method === "PUT")!;
    expect(write.headers.get("if-none-match")).toBe("*");
    // The original capability still exists, but its write condition now rejects it.
    const response = await fixture.fetchMock(
      `https://account.r2.cloudflarestorage.com/assets/${sourceKey}`,
      {
        method: "PUT",
        body: "late upload",
        headers: { "if-none-match": "*" },
        redirect: "manual",
      }
    );
    expect(response.status).toBe(412);
    expect(fixture.objects.get(sourceKey)?.body).toBe("");
  });

  it.each([
    null,
    "-1",
    "invalid",
    "9007199254740992",
  ])("rejects unconfirmed object size %s instead of charging zero", async (length) => {
    const headers: Record<string, string> = { etag: '"etag"' };
    if (length !== null) {
      headers["content-length"] = length;
    }
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(null, { headers }))
    );
    await expect(makeR2Http(config).head(sourceKey)).rejects.toThrow();
  });

  it("redacts unknown network errors at the Effect service boundary", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new Error("private-token-value"))
    );
    const app = R2Service.layer.pipe(
      Layer.provide(Layer.succeed(R2Config, config))
    );
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        return yield* (yield* R2Service).head(sourceKey).pipe(Effect.flip);
      }).pipe(Effect.provide(app))
    );
    expect(result._tag).toBe("ConflictError");
    expect(result.message).not.toContain("private-token-value");
  });
});
