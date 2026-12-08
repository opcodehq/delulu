import { Context, Effect, Layer, Schema } from "effect";

export class WordPressRequestError extends Schema.TaggedError<WordPressRequestError>()(
  "WordPressRequestError",
  {
    message: Schema.String,
    outcome: Schema.Literals(["rejected", "unknown"]),
  }
) {}

export interface WordPressRequest {
  readonly siteUrl: string;
  readonly siteId: string | null;
  readonly authorization: string;
  readonly path: string;
  readonly method: "GET" | "POST";
  readonly body?: unknown;
}

const DnsAnswer = Schema.Struct({
  Status: Schema.Number,
  Answer: Schema.optional(
    Schema.Array(Schema.Struct({ type: Schema.Number, data: Schema.String }))
  ),
});
const maxResponseBytes = 2 * 1024 * 1024;
const ipv4Address = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const publicIpv4 = (address: string): boolean => {
  if (!ipv4Address.test(address)) {
    return false;
  }
  const octets = address.split(".").map(Number);
  if (
    octets.length !== 4 ||
    octets.some((value) => !Number.isInteger(value) || value < 0 || value > 255)
  ) {
    return false;
  }
  const [a, b, c] = octets;
  return !(
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b! >= 64 && b! <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b! >= 16 && b! <= 31) ||
    (a === 192 && (b === 0 || b === 168 || (b === 88 && c === 99))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113)
  );
};
const forbiddenHost = /(?:^|\.)(?:localhost|local|internal|test|onion)$/;
const ipv4Host = /^\d+(?:\.\d+){3}$/;
const trailingSlashes = /\/+$/;
const trailingSlash = /\/$/;
const trailingHostnameDot = /\.$/;
export const normalizeWordPressSiteUrl = (value: string): string => {
  const url = new URL(value);
  url.hostname = url.hostname.replace(trailingHostnameDot, "");
  if (
    url.protocol !== "https:" ||
    url.port ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !url.hostname.includes(".") ||
    forbiddenHost.test(url.hostname) ||
    ipv4Host.test(url.hostname) ||
    url.hostname.includes(":")
  ) {
    throw new Error(
      "Use a public HTTPS site URL without credentials, a custom port, query or fragment"
    );
  }
  url.pathname = url.pathname.replace(trailingSlashes, "");
  if (url.pathname.includes("/wp-json")) {
    throw new Error("Enter the site URL, without /wp-json");
  }
  return url.href.replace(trailingSlash, "");
};

export const supportsPinnedWordPressRequests = (): boolean =>
  typeof process !== "undefined" &&
  Boolean(process.versions?.node) &&
  !(
    typeof navigator !== "undefined" &&
    navigator.userAgent === "Cloudflare-Workers"
  );

const readJson = async (response: Response): Promise<unknown> => {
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
      if (size > maxResponseBytes) {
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

const rejection = (status: number): boolean =>
  [400, 401, 403, 404, 405, 413, 415, 422, 429].includes(status);

/** Connect to the validated address while preserving TLS certificate verification for the original hostname. */
const pinnedSelfHostedRequest = async (
  input: WordPressRequest,
  signal: AbortSignal
): Promise<unknown> => {
  if (!supportsPinnedWordPressRequests()) {
    throw new WordPressRequestError({
      message:
        "Self-hosted WordPress requires a runtime with guarded outbound HTTPS",
      outcome: "rejected",
    });
  }
  const base = normalizeWordPressSiteUrl(input.siteUrl);
  const url = new URL(`${base}/wp-json/wp/v2/${input.path}`);
  const dnsUrl = new URL("https://cloudflare-dns.com/dns-query");
  dnsUrl.searchParams.set("name", url.hostname);
  dnsUrl.searchParams.set("type", "A");
  let address: string;
  try {
    const dnsResponse = await fetch(dnsUrl, {
      headers: { accept: "application/dns-json" },
      redirect: "error",
      signal,
    });
    if (!dnsResponse.ok) {
      throw new Error("DNS validation failed");
    }
    const dns = Schema.decodeUnknownSync(DnsAnswer)(
      await readJson(dnsResponse)
    );
    const addresses = (dns.Answer ?? [])
      .filter((entry) => entry.type === 1)
      .map((entry) => entry.data);
    if (
      dns.Status !== 0 ||
      addresses.length === 0 ||
      addresses.some((entry) => !publicIpv4(entry))
    ) {
      throw new Error("No public IPv4 address");
    }
    address = addresses[0]!;
  } catch {
    throw new WordPressRequestError({
      message: "The site must resolve to public IPv4 addresses",
      outcome: "rejected",
    });
  }
  const { request } = await import("node:https");
  return new Promise((resolve, reject) => {
    const body =
      input.body === undefined ? undefined : JSON.stringify(input.body);
    const req = request(
      {
        hostname: address,
        servername: url.hostname,
        port: 443,
        path: `${url.pathname}${url.search}`,
        method: input.method,
        agent: false,
        rejectUnauthorized: true,
        signal,
        headers: {
          host: url.hostname,
          authorization: input.authorization,
          accept: "application/json",
          ...(body === undefined
            ? {}
            : {
                "content-type": "application/json",
                "content-length": Buffer.byteLength(body),
              }),
        },
      },
      (response) => {
        const status = response.statusCode ?? 0;
        if (status < 200 || status >= 300) {
          response.resume();
          reject(
            new WordPressRequestError({
              message:
                "WordPress rejected the request. Check account permissions and site settings.",
              outcome: rejection(status) ? "rejected" : "unknown",
            })
          );
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          size += chunk.byteLength;
          if (size > maxResponseBytes) {
            response.destroy(new Error("Response limit exceeded"));
          } else {
            chunks.push(chunk);
          }
        });
        response.on("error", () =>
          reject(
            new WordPressRequestError({
              message: "The WordPress response was interrupted",
              outcome: "unknown",
            })
          )
        );
        response.on("end", () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
          } catch {
            reject(
              new WordPressRequestError({
                message: "WordPress returned an invalid response",
                outcome: "unknown",
              })
            );
          }
        });
      }
    );
    req.on("error", () =>
      reject(
        new WordPressRequestError({
          message: "The WordPress request did not return a confirmed outcome",
          outcome: "unknown",
        })
      )
    );
    req.end(body);
  });
};

export class WordPressHttp extends Context.Service<
  WordPressHttp,
  {
    readonly selfHostedAvailable: boolean;
    readonly request: (
      input: WordPressRequest
    ) => Effect.Effect<unknown, WordPressRequestError>;
  }
>()("@delulu/services/WordPressHttp") {
  static readonly layer = Layer.succeed(
    WordPressHttp,
    WordPressHttp.of({
      selfHostedAvailable: supportsPinnedWordPressRequests(),
      request: (input) =>
        Effect.tryPromise({
          try: async (parentSignal) => {
            const signal = AbortSignal.any([
              parentSignal,
              AbortSignal.timeout(20_000),
            ]);
            if (input.siteId === null) {
              return pinnedSelfHostedRequest(input, signal);
            }
            const response = await fetch(
              `https://public-api.wordpress.com/wp/v2/sites/${encodeURIComponent(input.siteId)}/${input.path}`,
              {
                method: input.method,
                headers: {
                  authorization: input.authorization,
                  accept: "application/json",
                  "content-type": "application/json",
                },
                body:
                  input.body === undefined
                    ? undefined
                    : JSON.stringify(input.body),
                redirect: "error",
                signal,
              }
            );
            if (!response.ok) {
              throw new WordPressRequestError({
                message:
                  "WordPress rejected the request. Check account permissions and site settings.",
                outcome: rejection(response.status) ? "rejected" : "unknown",
              });
            }
            return readJson(response);
          },
          catch: (error) =>
            error instanceof WordPressRequestError
              ? error
              : new WordPressRequestError({
                  message:
                    "The WordPress request did not return a confirmed outcome",
                  outcome: "unknown",
                }),
        }),
    })
  );
}

export const wordpressJson = (
  url: string,
  init: RequestInit
): Effect.Effect<unknown, WordPressRequestError> =>
  Effect.tryPromise({
    try: async () => {
      const response = await fetch(url, {
        ...init,
        redirect: "error",
        signal: AbortSignal.timeout(20_000),
      });
      if (!response.ok) {
        throw new Error("OAuth request failed");
      }
      return readJson(response);
    },
    catch: () =>
      new WordPressRequestError({
        message:
          "WordPress authorization could not be completed. Start a new connection.",
        outcome: "rejected",
      }),
  });
