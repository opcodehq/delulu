import { generateKeyPairSync } from "node:crypto";
import { UnauthorizedError } from "@delulu/contracts";
import type { AdvertisingStart } from "@delulu/contracts/advertising";
import { ClerkTokenVerifier, RateLimiterService } from "@delulu/services";
import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { makeBaseLayer, type makePgLayer } from "../src/base-layer";
import type { Env } from "../src/env";
import { integrationMaintenance } from "../src/maintenance";
export const subjects = {
  owner: `ads_owner_${crypto.randomUUID()}`,
  stranger: `ads_stranger_${crypto.randomUUID()}`,
};
const testClerk = (identities: typeof subjects) =>
  Layer.succeed(
    ClerkTokenVerifier,
    ClerkTokenVerifier.of({
      verify: (token) =>
        token === "owner" || token === "stranger"
          ? Effect.succeed({ sub: identities[token] })
          : Effect.fail(new UnauthorizedError({ message: "Invalid session" })),
    })
  );
export const advertisingBase = (
  pg: ReturnType<typeof makePgLayer>,
  identities = subjects,
  overrides: Pick<
    Env,
    | "BRAND_REVIEW_HOSTS"
    | "BRAND_CONNECTION_RETURNS"
    | "BRAND_DOMAIN_RECHECKS"
    | "CONNECTION_STATE_SECRET"
    | "JOBS"
    | "META_ADS_REDIRECT_URI"
    | "GOOGLE_ADS_REDIRECT_URI"
    | "FACEBOOK_CLIENT_ID"
    | "FACEBOOK_CLIENT_SECRET"
    | "GOOGLE_CLIENT_ID"
    | "GOOGLE_CLIENT_SECRET"
  > = {}
) =>
  makeBaseLayer(
    {
      ...overrides,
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
      clerk: testClerk(identities),
      pg,
      rateLimiter: RateLimiterService.inMemoryLayer({ sessionPerMinute: 200 }),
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

export const cleanupEvidence = Effect.fnUntraced(function* (
  provider: "google" | "meta",
  attemptId: string
) {
  const sql = yield* SqlClient.SqlClient;
  const table = sql(provider + "_ad_attempts");
  const key = provider + "-ads-credential-cleanup";
  yield* sql`UPDATE ${table} SET expires_at=now() WHERE id=${attemptId}`;
  const read = () =>
    sql<{ phase: string }>`SELECT phase FROM ${table} WHERE id=${attemptId}`;
  const schedule = () =>
    sql<{
      lastCompletedAt: Date;
    }>`SELECT last_completed_at FROM maintenance_schedules WHERE job_key=${key}`;
  yield* integrationMaintenance({});
  const disabled = yield* read();
  const options =
    provider === "meta"
      ? { META_ADS_CLEANUP: "true" }
      : { GOOGLE_ADS_CLEANUP: "true" };
  yield* integrationMaintenance(options);
  const first = yield* read();
  const [lease] = yield* schedule();
  yield* integrationMaintenance(options);
  const [again] = yield* schedule();
  return { disabled, first, lease, again };
});

export function signal() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
