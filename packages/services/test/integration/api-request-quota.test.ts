import { makePostgresTypes } from "@delulu/db/postgres-types";
import { getPlanLimits } from "@delulu/payments/plans";
import { PgClient } from "@effect/sql-pg";
import { Effect, String as EffectString, Layer, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { describe, expect, it } from "vitest";
import { BillingWebhookApplication } from "../../src/billing-webhooks";
import { DeploymentConfig } from "../../src/deployment";
import { EntitlementPolicy } from "../../src/entitlements";
import { IdentityService } from "../../src/identity";
import { PostHogConfig, ProductAnalytics } from "../../src/product-analytics";
import { QuotaGuard } from "../../src/quota";
import { PooledQuotaReservations } from "../../src/quota-reservations";
import {
  communityProductQuota,
  productTestAuthConfig,
  productTestJobs,
} from "./product-policy";

const parallel = 50;
const Pg = PgClient.layer({
  types: makePostgresTypes(),
  url: Redacted.make(
    process.env.DATABASE_URL ?? "postgres://delulu:delulu@localhost:5432/delulu"
  ),
  // Enough connections that the parallel cases really race in Postgres.
  maxConnections: parallel + 5,
  transformQueryNames: EffectString.camelToSnake,
  transformResultNames: EffectString.snakeToCamel,
  transformJson: false,
});
const hostedQuota = QuotaGuard.layer.pipe(
  Layer.provide([
    productTestAuthConfig,
    EntitlementPolicy.layer.pipe(
      Layer.provide(
        DeploymentConfig.layer({
          mode: "hosted",
          registrationEnabled: true,
          version: "test",
          communityApiRatePerMinute: 120,
        })
      )
    ),
    PooledQuotaReservations.layer.pipe(
      Layer.provide([productTestAuthConfig, productTestJobs])
    ),
  ])
);
const webhooks = BillingWebhookApplication.layer.pipe(
  Layer.provide([
    productTestJobs,
    ProductAnalytics.layer.pipe(
      Layer.provide(
        Layer.succeed(
          PostHogConfig,
          PostHogConfig.of({
            apiKey: "",
            host: "https://us.i.posthog.com",
            environment: "test",
            enabled: false,
          })
        )
      )
    ),
  ])
);
const app = (quota: Layer.Layer<QuotaGuard, never, SqlClient.SqlClient>) =>
  Layer.mergeAll(IdentityService.layer, quota, webhooks).pipe(
    Layer.provideMerge(Pg)
  );
const run = <A, E>(
  effect: Effect.Effect<
    A,
    E,
    | IdentityService
    | QuotaGuard
    | BillingWebhookApplication
    | SqlClient.SqlClient
  >,
  quota = hostedQuota
) => Effect.runPromise(effect.pipe(Effect.provide(app(quota))));

const echoLimit = getPlanLimits("ECHO").apiRequestsPerMonth;

const fixture = Effect.fn("test.apiRequestQuotaFixture")(function* (
  subscription: { plan: string; used: number; status?: string } | null
) {
  const sql = yield* SqlClient.SqlClient;
  const owner = yield* (yield* IdentityService).resolve({
    sub: `api_quota_${crypto.randomUUID()}`,
  });
  if (subscription) {
    yield* sql`INSERT INTO subscriptions (id, billing_owner_user_id, provider_subscription_id, plan, status, current_period_start, current_period_end, api_requests_per_month)
      VALUES (${crypto.randomUUID()}, ${owner.user.id}, ${crypto.randomUUID()}, ${subscription.plan}, ${subscription.status ?? "active"}, now(), now() + interval '1 month', ${subscription.used})`;
  }
  return {
    ownerUserId: owner.user.id,
    workspaceId: owner.personalWorkspace!.id,
  };
});
const usage = Effect.fn("test.apiRequestUsage")(function* (
  workspaceId: string
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{
    used: string | null;
    reservations: string;
  }>`SELECT (SELECT s.api_requests_per_month::text FROM subscriptions s WHERE s.billing_account_id = w.billing_account_id) AS used,
    (SELECT count(*) FROM quota_reservations r WHERE r.billing_account_id = w.billing_account_id)::text AS reservations
    FROM workspaces w WHERE w.id = ${workspaceId}`;
  return {
    used: rows[0]?.used === null ? null : Number(rows[0]?.used),
    reservations: Number(rows[0]?.reservations),
  };
});
const admitAll = (workspaceId: string, count: number) =>
  Effect.gen(function* () {
    const quota = yield* QuotaGuard;
    const outcomes = yield* Effect.all(
      Array.from({ length: count }, () =>
        quota.admitApiRequest(workspaceId).pipe(Effect.result)
      ),
      { concurrency: "unbounded" }
    );
    return {
      admitted: outcomes.filter((o) => o._tag === "Success").length,
      errors: outcomes.flatMap((o) =>
        o._tag === "Failure" ? [o.failure] : []
      ),
    };
  });

describe("API-key request admission", () => {
  it("admits up to the monthly limit exactly and rejects the next request", async () => {
    const result = await run(
      Effect.gen(function* () {
        const quota = yield* QuotaGuard;
        const f = yield* fixture({ plan: "ECHO", used: echoLimit - 1 });
        yield* quota.admitApiRequest(f.workspaceId);
        const atLimit = yield* usage(f.workspaceId);
        const rejected = yield* quota
          .admitApiRequest(f.workspaceId)
          .pipe(Effect.flip);
        return { atLimit, rejected, after: yield* usage(f.workspaceId) };
      })
    );
    expect(result.atLimit).toEqual({ used: echoLimit, reservations: 0 });
    expect(result.rejected).toMatchObject({
      _tag: "QuotaExceededError",
      resource: "apiRequestsPerMonth",
      limit: echoLimit,
      current: echoLimit + 1,
    });
    expect(result.after).toEqual({ used: echoLimit, reservations: 0 });
  });

  it("never admits past the limit under parallel requests", async () => {
    const result = await run(
      Effect.gen(function* () {
        const f = yield* fixture({ plan: "ECHO", used: echoLimit - 10 });
        const outcome = yield* admitAll(f.workspaceId, parallel);
        return { ...outcome, usage: yield* usage(f.workspaceId) };
      })
    );
    expect(result.admitted).toBe(10);
    expect(result.errors).toHaveLength(parallel - 10);
    expect(result.errors.every((e) => e._tag === "QuotaExceededError")).toBe(
      true
    );
    expect(result.usage).toEqual({ used: echoLimit, reservations: 0 });
  });

  it("counts every parallel request below the limit without lost updates or reservation rows", async () => {
    const result = await run(
      Effect.gen(function* () {
        const f = yield* fixture({ plan: "ECHO", used: 0 });
        const outcome = yield* admitAll(f.workspaceId, parallel);
        return { ...outcome, usage: yield* usage(f.workspaceId) };
      })
    );
    expect(result.admitted).toBe(parallel);
    expect(result.usage).toEqual({ used: parallel, reservations: 0 });
  });

  it("stays exact while old reservation-based instances admit concurrently during rollout", async () => {
    const result = await run(
      Effect.gen(function* () {
        const quota = yield* QuotaGuard;
        const f = yield* fixture({ plan: "ECHO", used: echoLimit - 10 });
        const outcomes = yield* Effect.all(
          Array.from({ length: parallel }, (_, index) =>
            (index % 2 === 0
              ? quota.admitApiRequest(f.workspaceId)
              : quota.charge({
                  workspaceId: f.workspaceId,
                  resource: "apiRequestsPerMonth",
                  idempotencyKey: `api-request:${crypto.randomUUID()}`,
                })
            ).pipe(Effect.result)
          ),
          { concurrency: "unbounded" }
        );
        return {
          admitted: outcomes.filter((o) => o._tag === "Success").length,
          usage: yield* usage(f.workspaceId),
        };
      })
    );
    expect(result.admitted).toBe(10);
    expect(result.usage.used).toBe(echoLimit);
  });

  it("keeps counting on unlimited plans", async () => {
    const result = await run(
      Effect.gen(function* () {
        const f = yield* fixture({ plan: "COMMUNITY", used: 10_000_000 });
        const outcome = yield* admitAll(f.workspaceId, 5);
        return { ...outcome, usage: yield* usage(f.workspaceId) };
      })
    );
    expect(getPlanLimits("COMMUNITY").apiRequestsPerMonth).toBe(-1);
    expect(result.admitted).toBe(5);
    expect(result.usage).toEqual({ used: 10_000_005, reservations: 0 });
  });

  it("requires an active subscription on hosted deployments", async () => {
    const result = await run(
      Effect.gen(function* () {
        const quota = yield* QuotaGuard;
        const none = yield* fixture(null);
        const canceled = yield* fixture({
          plan: "ECHO",
          used: 0,
          status: "canceled",
        });
        return {
          none: yield* quota
            .admitApiRequest(none.workspaceId)
            .pipe(Effect.flip),
          canceled: yield* quota
            .admitApiRequest(canceled.workspaceId)
            .pipe(Effect.flip),
          canceledUsage: yield* usage(canceled.workspaceId),
        };
      })
    );
    expect(result.none).toMatchObject({
      _tag: "ForbiddenError",
      message: "An active subscription is required",
    });
    expect(result.canceled._tag).toBe("ForbiddenError");
    expect(result.canceledUsage).toEqual({ used: 0, reservations: 0 });
  });

  it("bypasses metering for community deployments", async () => {
    const result = await run(
      Effect.gen(function* () {
        const quota = yield* QuotaGuard;
        const none = yield* fixture(null);
        const exhausted = yield* fixture({ plan: "ECHO", used: echoLimit });
        yield* quota.admitApiRequest(none.workspaceId);
        yield* quota.admitApiRequest(exhausted.workspaceId);
        return {
          none: yield* usage(none.workspaceId),
          exhausted: yield* usage(exhausted.workspaceId),
        };
      }),
      communityProductQuota
    );
    expect(result.none).toEqual({ used: null, reservations: 0 });
    expect(result.exhausted).toEqual({ used: echoLimit, reservations: 0 });
  });

  it("resets the budget when the billing period renews", async () => {
    const result = await run(
      Effect.gen(function* () {
        const quota = yield* QuotaGuard;
        const webhook = yield* BillingWebhookApplication;
        const sql = yield* SqlClient.SqlClient;
        const f = yield* fixture(null);
        const event = {
          _tag: "SubscriptionChanged" as const,
          eventId: `event_${crypto.randomUUID()}`,
          billingOwnerUserId: f.ownerUserId,
          providerCustomerId: `customer_${crypto.randomUUID()}`,
          providerSubscriptionId: `subscription_${crypto.randomUUID()}`,
          plan: "ECHO",
          status: "active",
          currentPeriodStart: "2026-12-01T00:00:00.000Z",
          currentPeriodEnd: "2027-01-01T00:00:00.000Z",
          addons: {},
        };
        yield* webhook.apply(event);
        yield* sql`UPDATE subscriptions SET api_requests_per_month = ${echoLimit} WHERE billing_owner_user_id = ${f.ownerUserId}`;
        const exhausted = yield* quota
          .admitApiRequest(f.workspaceId)
          .pipe(Effect.flip);
        yield* webhook.apply({
          ...event,
          eventId: `event_${crypto.randomUUID()}`,
          currentPeriodStart: "2027-01-01T00:00:00.000Z",
          currentPeriodEnd: "2027-02-01T00:00:00.000Z",
        });
        yield* quota.admitApiRequest(f.workspaceId);
        return { exhausted, renewed: yield* usage(f.workspaceId) };
      })
    );
    expect(result.exhausted._tag).toBe("QuotaExceededError");
    expect(result.renewed).toEqual({ used: 1, reservations: 0 });
  });
});
