import { ConflictError } from "@delulu/contracts";
import { Context, Effect, Layer } from "effect";
import {
  makeR2Http,
  type R2ObjectMetadata,
  type R2SealInput,
  R2TransportError,
} from "./r2-http";

export type { R2ObjectMetadata, R2SealInput } from "./r2-http";

const trailingSlash = /\/$/;

export class R2Config extends Context.Service<
  R2Config,
  {
    readonly accountId: string;
    readonly accessKeyId: string;
    readonly secretAccessKey: string;
    readonly bucket: string;
    readonly publicBaseUrl: string;
  }
>()("@delulu/services/R2Config") {}

export class R2Service extends Context.Service<
  R2Service,
  {
    readonly configured: boolean;
    /** Legacy callers do not get size or single-write guarantees. */
    readonly presignPut: (key: string) => Effect.Effect<string, ConflictError>;
    readonly presignVerifiedPut: (
      key: string,
      input: { readonly contentType: string; readonly sizeBytes?: number }
    ) => Effect.Effect<
      {
        readonly url: string;
        readonly headers: Readonly<Record<string, string>>;
        readonly expiresAt: string;
      },
      ConflictError
    >;
    readonly presignGet: (key: string) => Effect.Effect<string, ConflictError>;
    readonly head: (
      key: string
    ) => Effect.Effect<R2ObjectMetadata, ConflictError>;
    readonly hashSha256: (key: string) => Effect.Effect<string, ConflictError>;
    /** The caller pins one source ETag and destination key before releasing its row lock. */
    readonly sealUpload: (
      input: R2SealInput
    ) => Effect.Effect<R2ObjectMetadata, ConflictError>;
    /** Retain this zero-byte anti-replay fence; never issue public PUT URLs for final keys. */
    readonly retireUpload: (key: string) => Effect.Effect<void, ConflictError>;
    readonly remove: (key: string) => Effect.Effect<void, ConflictError>;
    readonly publicUrl: (key: string) => string;
  }
>()("@delulu/services/R2Service") {
  static readonly layer = Layer.effect(
    R2Service,
    Effect.gen(function* () {
      const config = yield* R2Config;
      const http = makeR2Http(config);
      const run = <A>(operation: string, f: () => Promise<A>) =>
        Effect.tryPromise({
          try: f,
          catch: (error) =>
            new ConflictError({
              message:
                error instanceof R2TransportError
                  ? error.message
                  : `Unable to ${operation} object storage`,
              resource: "media",
            }),
        });
      return R2Service.of({
        configured: http.configured,
        presignPut: (key) =>
          run(
            "prepare an upload to",
            async () => (await http.presign("PUT", key)).url
          ),
        presignVerifiedPut: (key, input) =>
          run("prepare an upload to", () =>
            http.presignVerifiedPut(key, input)
          ),
        presignGet: (key) =>
          run(
            "prepare a download from",
            async () => (await http.presign("GET", key)).url
          ),
        head: (key) => run("inspect", () => http.head(key)),
        hashSha256: (key) => run("verify", () => http.hashSha256(key)),
        sealUpload: (input) =>
          run("seal an upload in", () => http.sealUpload(input)),
        retireUpload: (key) =>
          run("retire an upload in", () => http.retireUpload(key)),
        remove: (key) =>
          run("remove an object from", async () => {
            const response = await http.request("DELETE", key);
            if (!response.ok && response.status !== 404) {
              throw new R2TransportError(
                "Object deletion did not return a confirmed outcome"
              );
            }
          }),
        publicUrl: (key) =>
          `${config.publicBaseUrl.replace(trailingSlash, "")}/${key.split("/").map(encodeURIComponent).join("/")}`,
      });
    })
  );
}
