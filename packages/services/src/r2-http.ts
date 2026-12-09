import { createHash } from "node:crypto";
import { Schema } from "effect";

export interface R2HttpConfig {
  readonly accountId: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly bucket: string;
}

export interface R2ObjectMetadata {
  readonly size: number;
  readonly contentType: string;
  readonly etag?: string;
  readonly uploadFingerprint?: string;
  readonly uploadState?: string;
}

export interface R2SealInput {
  readonly sourceKey: string;
  readonly destinationKey: string;
  readonly expectedETag: string;
  readonly expectedSize: number;
  readonly contentType: string;
  readonly expectedSha256?: string;
}

const controlCharacters = /\p{Cc}/u;
const headerWhitespace = /[\t ]+/g;
const amzDatePunctuation = /[:-]|\.\d{3}/g;
const extraUriCharacters = /[!'()*]/g;
const strongETag = /^"[\x21\x23-\x7e]{1,256}"$/;
const decimalLength = /^(0|[1-9]\d*)$/;
const hexadecimalHash = /^[a-f0-9]{64}$/;
const ObjectKey = Schema.String.check(
  Schema.makeFilter(
    (key) =>
      (key.length > 0 &&
        !key.startsWith("/") &&
        new TextEncoder().encode(key).length <= 1024 &&
        !controlCharacters.test(key) &&
        !key
          .split("/")
          .some((segment) => segment === "." || segment === "..")) ||
      "Invalid object key"
  )
);
const ContentType = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(256),
  Schema.makeFilter(
    (value) => !controlCharacters.test(value) || "Invalid content type"
  )
);
const ObjectSize = Schema.Number.check(
  Schema.isInt(),
  Schema.isBetween({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })
);
const VerifiedPutInput = Schema.Struct({
  contentType: ContentType,
  sizeBytes: Schema.optional(ObjectSize),
});
const ETag = Schema.String.check(Schema.isPattern(strongETag));
const Hash = Schema.String.check(Schema.isPattern(hexadecimalHash));
const SealInput = Schema.Struct({
  sourceKey: ObjectKey,
  destinationKey: ObjectKey,
  expectedETag: ETag,
  expectedSize: ObjectSize,
  contentType: ContentType,
  expectedSha256: Schema.optional(Hash),
});

export class R2TransportError extends Error {}

interface StreamingRequestInit extends RequestInit {
  readonly duplex?: "half";
}
type FixedLengthStreamConstructor = new (
  size: number
) => ReadableWritablePair<Uint8Array, Uint8Array>;

const encodeComponent = (value: string): string =>
  encodeURIComponent(value).replace(
    extraUriCharacters,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`
  );
const encodeKey = (key: string): string =>
  Schema.decodeUnknownSync(ObjectKey)(key)
    .split("/")
    .map(encodeComponent)
    .join("/");
const hex = (value: ArrayBuffer): string =>
  Array.from(new Uint8Array(value), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
const sha256 = async (value: string): Promise<string> =>
  hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
const hmac = async (key: ArrayBuffer, value: string): Promise<ArrayBuffer> => {
  const imported = await crypto.subtle.importKey(
    "raw",
    key,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  return crypto.subtle.sign("HMAC", imported, new TextEncoder().encode(value));
};
const signingKey = async (
  secret: string,
  date: string
): Promise<ArrayBuffer> => {
  let key = new TextEncoder().encode(`AWS4${secret}`).buffer as ArrayBuffer;
  for (const part of [date, "auto", "s3", "aws4_request"]) {
    key = await hmac(key, part);
  }
  return key;
};
const canonicalHeaders = (headers: Readonly<Record<string, string>>) =>
  Object.entries(headers)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(
      ([name, value]) =>
        `${name}:${value.trim().replace(headerWhitespace, " ")}\n`
    )
    .join("");
const fail = (message: string): never => {
  throw new R2TransportError(message);
};

const readMetadata = (response: Response): R2ObjectMetadata => {
  const length = Schema.decodeUnknownSync(
    Schema.String.check(Schema.isPattern(decimalLength))
  )(response.headers.get("content-length"));
  return {
    size: Schema.decodeUnknownSync(ObjectSize)(Number(length)),
    contentType: Schema.decodeUnknownSync(ContentType)(
      response.headers.get("content-type") ?? "application/octet-stream"
    ),
    etag: Schema.decodeUnknownSync(ETag)(response.headers.get("etag")),
    ...(response.headers.has("x-amz-meta-upload-fingerprint")
      ? {
          uploadFingerprint: response.headers.get(
            "x-amz-meta-upload-fingerprint"
          )!,
        }
      : {}),
    ...(response.headers.has("x-amz-meta-upload-state")
      ? { uploadState: response.headers.get("x-amz-meta-upload-state")! }
      : {}),
  };
};

/** Sign only this configured origin. Keys cannot change the authority or path hierarchy. */
export const makeR2Http = (config: R2HttpConfig) => {
  const endpoint = `https://${config.accountId}.r2.cloudflarestorage.com`;
  const configured = Boolean(
    config.accountId &&
      config.accessKeyId &&
      config.secretAccessKey &&
      config.bucket
  );
  const pathFor = (key: string) =>
    `/${encodeComponent(config.bucket)}/${encodeKey(key)}`;
  const signature = async (
    canonical: string,
    date: string,
    amzDate: string
  ) => {
    const scope = `${date}/auto/s3/aws4_request`;
    return hex(
      await hmac(
        await signingKey(config.secretAccessKey, date),
        `AWS4-HMAC-SHA256\n${amzDate}\n${scope}\n${await sha256(canonical)}`
      )
    );
  };
  const presign = async (
    method: "GET" | "PUT",
    key: string,
    requestHeaders: Readonly<Record<string, string>> = {}
  ) => {
    if (!configured) {
      return fail("Object storage is not configured");
    }
    const now = new Date();
    const amzDate = now.toISOString().replace(amzDatePunctuation, "");
    const date = amzDate.slice(0, 8);
    const scope = `${date}/auto/s3/aws4_request`;
    const path = pathFor(key);
    const headers = { host: new URL(endpoint).host, ...requestHeaders };
    const names = Object.keys(headers).sort().join(";");
    const query = Object.entries({
      "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
      "X-Amz-Credential": `${config.accessKeyId}/${scope}`,
      "X-Amz-Date": amzDate,
      "X-Amz-Expires": "3600",
      "X-Amz-SignedHeaders": names,
    })
      .sort(([left], [right]) => left.localeCompare(right))
      .map(
        ([name, value]) => `${encodeComponent(name)}=${encodeComponent(value)}`
      )
      .join("&");
    const canonical = [
      method,
      path,
      query,
      canonicalHeaders(headers),
      names,
      "UNSIGNED-PAYLOAD",
    ].join("\n");
    return {
      url: `${endpoint}${path}?${query}&X-Amz-Signature=${await signature(canonical, date, amzDate)}`,
      expiresAt: new Date(now.getTime() + 3_600_000).toISOString(),
    };
  };
  const request = async (
    method: "GET" | "HEAD" | "DELETE" | "PUT",
    key: string,
    extra: Readonly<Record<string, string>> = {},
    body?: ReadableStream<Uint8Array>,
    signal?: AbortSignal
  ) => {
    if (!configured) {
      return fail("Object storage is not configured");
    }
    const amzDate = new Date().toISOString().replace(amzDatePunctuation, "");
    const date = amzDate.slice(0, 8);
    const path = pathFor(key);
    const payloadHash = body ? "UNSIGNED-PAYLOAD" : await sha256("");
    const headers = {
      host: new URL(endpoint).host,
      "x-amz-date": amzDate,
      "x-amz-content-sha256": payloadHash,
      ...extra,
    };
    const names = Object.keys(headers).sort().join(";");
    const canonical = [
      method,
      path,
      "",
      canonicalHeaders(headers),
      names,
      payloadHash,
    ].join("\n");
    const init: StreamingRequestInit = {
      method,
      headers: {
        ...headers,
        authorization: `AWS4-HMAC-SHA256 Credential=${config.accessKeyId}/${date}/auto/s3/aws4_request, SignedHeaders=${names}, Signature=${await signature(canonical, date, amzDate)}`,
      },
      ...(method === "PUT" ? { body: body ?? "" } : {}),
      ...(body ? { duplex: "half" as const } : {}),
      redirect: "manual",
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(30_000)])
        : AbortSignal.timeout(30_000),
    };
    const response = await fetch(`${endpoint}${path}`, init);
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      return fail("Object storage redirects are not allowed");
    }
    return response;
  };
  const stat = async (key: string): Promise<R2ObjectMetadata | null> => {
    const response = await request("HEAD", key);
    if (response.status === 404) {
      return null;
    }
    if (!response.ok) {
      return fail("Object metadata could not be confirmed");
    }
    return readMetadata(response);
  };
  const head = async (key: string): Promise<R2ObjectMetadata> =>
    (await stat(key)) ?? fail("Object is unavailable");
  const hashSha256 = async (
    key: string,
    expected?: { readonly etag: string; readonly size: number }
  ): Promise<string> => {
    const response = await request(
      "GET",
      key,
      expected ? { "if-match": expected.etag } : {}
    );
    if (!(response.ok && response.body)) {
      return fail("Object integrity could not be confirmed");
    }
    const hash = createHash("sha256");
    const reader = response.body.getReader();
    let size = 0;
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) {
          break;
        }
        size += chunk.value.byteLength;
        if (expected && size > expected.size) {
          return fail("Object length changed during verification");
        }
        hash.update(chunk.value);
      }
      if (expected && size !== expected.size) {
        return fail("Object length changed during verification");
      }
      return hash.digest("hex");
    } finally {
      await reader.cancel();
    }
  };
  /** A zero-byte fence also blocks PUTs that were already in flight before URL expiry. */
  const retireUpload = async (key: string): Promise<void> => {
    const current = await stat(key);
    if (current?.size === 0 && current.uploadState === "retired") {
      return;
    }
    const response = await request("PUT", key, {
      "content-length": "0",
      "content-type": "application/octet-stream",
      "x-amz-meta-upload-state": "retired",
      ...(current ? { "if-match": current.etag! } : { "if-none-match": "*" }),
    });
    if (!response.ok && response.status !== 412) {
      return fail("Upload retirement did not return a confirmed outcome");
    }
    const final = await head(key);
    if (final.size !== 0 || final.uploadState !== "retired") {
      return fail("Upload retirement could not be verified");
    }
  };
  // A destination condition is essential: source-only CopyObject conditions do
  // not fence a late copy against a purge of its destination.
  const streamSealedObject = async (
    input: R2SealInput,
    fingerprint: string
  ): Promise<void> => {
    const source = await request("GET", input.sourceKey, {
      "if-match": input.expectedETag,
    });
    if (!(source.ok && source.body)) {
      await source.body?.cancel();
      return fail("The uploaded object changed. Start a new upload.");
    }
    try {
      const metadata = readMetadata(source);
      if (
        metadata.etag !== input.expectedETag ||
        metadata.size !== input.expectedSize ||
        metadata.contentType !== input.contentType ||
        metadata.uploadState === "retired"
      ) {
        return fail("The uploaded object changed. Start a new upload.");
      }
    } catch (error) {
      await source.body.cancel();
      throw error;
    }
    let transferred = 0;
    const bounded = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        transferred += chunk.byteLength;
        if (transferred > input.expectedSize) {
          throw new R2TransportError(
            "The uploaded object exceeds its declared length"
          );
        }
        controller.enqueue(chunk);
      },
      flush() {
        if (transferred !== input.expectedSize) {
          throw new R2TransportError(
            "The uploaded object has an incomplete length"
          );
        }
      },
    });
    // Workers derives Content-Length from FixedLengthStream; Node fetch derives
    // it from the signed header while duplex streams the body without buffering.
    const FixedLength = Reflect.get(globalThis, "FixedLengthStream") as
      | FixedLengthStreamConstructor
      | undefined;
    const pair =
      typeof FixedLength === "function"
        ? new FixedLength(input.expectedSize)
        : bounded;
    const stream =
      pair === bounded ? source.body : source.body.pipeThrough(bounded);
    const abort = new AbortController();
    const transfer = stream
      .pipeTo(pair.writable, {
        signal: AbortSignal.any([abort.signal, AbortSignal.timeout(30_000)]),
      })
      .then(
        () => ({ ok: true as const }),
        (error: unknown) => ({ ok: false as const, error })
      );
    try {
      const response = await request(
        "PUT",
        input.destinationKey,
        {
          "content-length": String(input.expectedSize),
          "content-type": input.contentType,
          "if-none-match": "*",
          "x-amz-meta-upload-fingerprint": fingerprint,
          "x-amz-meta-upload-state": "sealed",
        },
        pair.readable,
        abort.signal
      );
      if (response.status === 412) {
        // Another identical attempt, or a purge fence, won. HEAD below must
        // prove the exact immutable upload before this attempt may succeed.
        await response.body?.cancel();
        return;
      }
      if (!response.ok) {
        await response.body?.cancel();
        return fail("Upload sealing did not return a confirmed outcome");
      }
      const result = await transfer;
      if (!result.ok) {
        throw result.error;
      }
      await response.body?.cancel();
    } finally {
      abort.abort();
      await transfer;
    }
  };
  const sealUpload = async (input: R2SealInput): Promise<R2ObjectMetadata> => {
    const valid = Schema.decodeUnknownSync(SealInput)(input);
    if (valid.sourceKey === valid.destinationKey) {
      return fail("Staging and sealed object keys must differ");
    }
    const fingerprint = await sha256(
      JSON.stringify([
        valid.sourceKey,
        valid.expectedETag,
        valid.expectedSize,
        valid.contentType,
        valid.expectedSha256 ?? null,
      ])
    );
    let final = await stat(valid.destinationKey);
    if (!final) {
      await streamSealedObject(valid, fingerprint);
      final = await head(valid.destinationKey);
    }
    if (
      final.size !== valid.expectedSize ||
      final.contentType !== valid.contentType ||
      final.uploadFingerprint !== fingerprint ||
      final.uploadState !== "sealed"
    ) {
      return fail("The sealed object does not match this upload");
    }
    if (
      valid.expectedSha256 &&
      (await hashSha256(valid.destinationKey, {
        etag: final.etag!,
        size: final.size,
      })) !== valid.expectedSha256
    ) {
      return fail("Object integrity verification failed");
    }
    await retireUpload(valid.sourceKey);
    return final;
  };
  const presignVerifiedPut = async (
    key: string,
    input: typeof VerifiedPutInput.Type
  ) => {
    const valid = Schema.decodeUnknownSync(VerifiedPutInput)(input);
    const headers = {
      "content-type": valid.contentType,
      "if-none-match": "*",
      ...(valid.sizeBytes === undefined
        ? {}
        : { "content-length": String(valid.sizeBytes) }),
    };
    return { ...(await presign("PUT", key, headers)), headers };
  };
  return {
    configured,
    presign,
    presignVerifiedPut,
    request,
    head,
    stat,
    hashSha256,
    sealUpload,
    retireUpload,
  };
};
