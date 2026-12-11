import { Context, Effect, Layer, Schema } from "effect";

/**
 * A provider request failure. `rejected` means the provider confirmed it did not
 * apply the request (safe to retry); `unknown` means the effect may have
 * happened and must be verified before anything is sent again. Messages are
 * fixed strings and never include credentials or provider response bodies.
 */
export class CmsRequestError extends Schema.TaggedError<CmsRequestError>()(
  "CmsRequestError",
  {
    message: Schema.String,
    outcome: Schema.Literals(["rejected", "unknown"]),
  }
) {}

export const maxCmsResponseBytes = 2 * 1024 * 1024;
export const cmsRequestTimeoutMs = 20_000;

/** Reads a bounded JSON response body. */
export const readCmsJson = async (response: Response): Promise<unknown> => {
  if (!response.body) {
    throw new Error("Empty response");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) {
        break;
      }
      size += chunk.value.byteLength;
      if (size > maxCmsResponseBytes) {
        throw new Error("Response limit exceeded");
      }
      chunks.push(chunk.value);
    }
  } finally {
    await reader.cancel();
  }
  const combined = new Uint8Array(size);
  let position = 0;
  for (const chunk of chunks) {
    combined.set(chunk, position);
    position += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder().decode(combined));
};

/** Statuses that confirm the provider did not apply a write. Everything else is uncertain. */
export const isConfirmedRejection = (status: number): boolean =>
  [400, 401, 403, 404, 405, 409, 413, 415, 422, 428, 429].includes(status);

const shopHostPattern = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;
const shopProtocolPattern = /^https?:\/\//;
const trailingPathPattern = /\/.*$/;

/** Normalizes user input such as `store`, `store.myshopify.com` or its admin URL to the permanent shop host. */
export const normalizeShopDomain = (value: string): string | null => {
  const trimmed = value
    .trim()
    .toLowerCase()
    .replace(shopProtocolPattern, "")
    .replace(trailingPathPattern, "");
  const host = trimmed.includes(".") ? trimmed : `${trimmed}.myshopify.com`;
  return host.length <= 255 && shopHostPattern.test(host) ? host : null;
};

/** Fixed provider API hosts. Requests anywhere else are refused before credentials leave the process. */
export const cmsProviderLabel = (url: URL): string | null => {
  if (url.protocol !== "https:" || url.port || url.username || url.password) {
    return null;
  }
  if (url.hostname === "api.webflow.com") {
    return "Webflow";
  }
  if (url.hostname === "www.wixapis.com") {
    return "Wix";
  }
  if (shopHostPattern.test(url.hostname)) {
    return "Shopify";
  }
  return null;
};

export interface CmsHttpRequest {
  readonly url: string;
  readonly method: "GET" | "POST" | "PATCH";
  readonly headers?: Readonly<Record<string, string>>;
  readonly json?: unknown;
  readonly form?: Readonly<Record<string, string>>;
}

export class CmsHttp extends Context.Service<
  CmsHttp,
  {
    readonly request: (
      input: CmsHttpRequest
    ) => Effect.Effect<unknown, CmsRequestError>;
  }
>()("@delulu/services/CmsHttp") {
  static readonly layer = Layer.succeed(
    CmsHttp,
    CmsHttp.of({
      request: (input) => {
        let url: URL;
        try {
          url = new URL(input.url);
        } catch {
          return Effect.fail(
            new CmsRequestError({
              message: "The provider request address is invalid",
              outcome: "rejected",
            })
          );
        }
        const label = cmsProviderLabel(url);
        if (!label) {
          return Effect.fail(
            new CmsRequestError({
              message: "Requests are limited to the provider's API host",
              outcome: "rejected",
            })
          );
        }
        return Effect.tryPromise({
          try: async (parentSignal) => {
            const response = await fetch(url, {
              method: input.method,
              headers: {
                accept: "application/json",
                ...(input.json === undefined
                  ? {}
                  : { "content-type": "application/json" }),
                ...(input.form === undefined
                  ? {}
                  : { "content-type": "application/x-www-form-urlencoded" }),
                ...input.headers,
              },
              body:
                input.json === undefined
                  ? input.form === undefined
                    ? undefined
                    : new URLSearchParams(input.form)
                  : JSON.stringify(input.json),
              redirect: "error",
              signal: AbortSignal.any([
                parentSignal,
                AbortSignal.timeout(cmsRequestTimeoutMs),
              ]),
            });
            if (!response.ok) {
              await response.body?.cancel();
              throw new CmsRequestError({
                message: `${label} rejected the request. Check the connection's permissions and settings.`,
                outcome: isConfirmedRejection(response.status)
                  ? "rejected"
                  : "unknown",
              });
            }
            return readCmsJson(response);
          },
          catch: (error) =>
            error instanceof CmsRequestError
              ? error
              : new CmsRequestError({
                  message: `The ${label} request did not return a confirmed outcome`,
                  outcome: "unknown",
                }),
        });
      },
    })
  );
}
