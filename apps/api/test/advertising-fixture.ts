import { generateKeyPairSync } from "node:crypto";
import { UnauthorizedError } from "@delulu/contracts";
import type { AdvertisingStart } from "@delulu/contracts/advertising";
import { ClerkTokenVerifier, RateLimiterService } from "@delulu/services";
import { Effect, Layer } from "effect";
import { makeBaseLayer, type makePgLayer } from "../src/base-layer";
import type { Env } from "../src/env";
export const subjects = {
  owner: `ads_owner_${crypto.randomUUID()}`,
  stranger: `ads_stranger_${crypto.randomUUID()}`,
};
const clerk = Layer.succeed(
  ClerkTokenVerifier,
  ClerkTokenVerifier.of({
    verify: (token) =>
      token === "owner" || token === "stranger"
        ? Effect.succeed({ sub: subjects[token] })
        : Effect.fail(new UnauthorizedError({ message: "Invalid session" })),
  })
);
export const advertisingBase = (pg: ReturnType<typeof makePgLayer>) =>
  makeBaseLayer(
    {
      DATABASE_URL:
        process.env.DATABASE_URL ??
        "postgres://delulu:delulu@localhost:5432/delulu",
      ENCRYPTION_SECRET: "ads-http-test-secret",
      DELULU_DEPLOYMENT_MODE: "self_hosted",
      APP_BASE_URL: "https://app.example.com",
      AS_SIGNING_KEY: generateKeyPairSync("ec", { namedCurve: "P-256" })
        .privateKey.export({ type: "pkcs8", format: "pem" })
        .toString(),
    } as unknown as Env,
    {
      clerk,
      pg,
      rateLimiter: RateLimiterService.inMemoryLayer({ sessionPerMinute: 100 }),
    }
  );
export function advertisingCalls(
  handler: (request: Request) => Promise<Response>,
  provider: "google" | "meta",
  workspace: () => string
) {
  const call = (name: string, body: unknown, token = "owner") =>
    handler(
      new Request(
        "https://api.test/v1/workspaces/" +
          workspace() +
          "/advertising/" +
          provider +
          "/" +
          name,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(token ? { authorization: "Bearer " + token } : {}),
          },
          body: JSON.stringify(body),
        }
      )
    );
  async function start() {
    const response = await call("start", {});

    const { url, attemptId, proof } =
      (await response.json()) as typeof AdvertisingStart.Type;
    return {
      response,
      attempt: { attemptId, proof },
      state: new URL(url).searchParams.get("state")!,
    };
  }
  return { call, start };
}
