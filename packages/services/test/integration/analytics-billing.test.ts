import { AnalyticsProviderError } from "@delulu/core/domain/analytics";
import { makePostgresTypes } from "@delulu/db/postgres-types";
import { PgClient } from "@effect/sql-pg";
import { Effect, String as EffectString, Layer, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { describe, expect, it } from "vitest";
import { AnalyticsService, LiveInsightsProvider } from "../../src/analytics";
import {
  makeAnalyticsCacheLayer,
  makeMemoryAnalyticsCacheLayer,
} from "../../src/analytics-cache";
import { type EnqueueJob, JobService } from "../../src/jobs";
import { WorkspaceWebhookConfig } from "../../src/workspace-webhooks";

const Jobs = Layer.succeed(
  JobService,
  JobService.of({
    enqueue: () => Effect.succeed("test-job"),
    cancel: () => Effect.void,
  })
);

import { BillingService } from "../../src/billing";
import { BillingReconciliation } from "../../src/billing-reconciliation";
import { BillingOwnerTransfers } from "../../src/billing-transfer";
import { BillingWebhookApplication } from "../../src/billing-webhooks";
import { AuthConfig } from "../../src/config";
import { IdentityService } from "../../src/identity";
import { PostHogConfig, ProductAnalytics } from "../../src/product-analytics";
import { PooledQuotaReservations } from "../../src/quota-reservations";
import { provisionPaidSubscription } from "./paid-subscription";

const storedAnalytics = (cache: Map<string, string>) =>
  makeAnalyticsCacheLayer({
    get: async (key) => cache.get(key) ?? null,
    put: async (key, value) => {
      cache.set(key, value);
    },
  });

const Pg = PgClient.layer({
  types: makePostgresTypes(),
  url: Redacted.make(
    process.env.DATABASE_URL ?? "postgres://delulu:delulu@localhost:5432/delulu"
  ),
  transformQueryNames: EffectString.camelToSnake,
  transformResultNames: EffectString.snakeToCamel,
  transformJson: true,
});
const Provider = Layer.succeed(
  LiveInsightsProvider,
  LiveInsightsProvider.of({
    xAnalyticsEnabled: false,
    refreshGrant: () => Effect.die("Unexpected grant refresh"),
    fetchPeriod: () =>
      Effect.fail(
        new AnalyticsProviderError({
          message: "not used by operational tests",
          retryable: false,
        })
      ),
    fetchRecentMedia: () =>
      Effect.fail(
        new AnalyticsProviderError({
          message: "not used by operational tests",
          retryable: false,
        })
      ),
  })
);
const Analytics = AnalyticsService.layer.pipe(
  Layer.provide([makeMemoryAnalyticsCacheLayer(), Provider, Jobs])
);
const Config = Layer.succeed(
  AuthConfig,
  AuthConfig.of({
    clerkIssuer: "",
    clerkJwtKey: "",
    asIssuer: "https://api.delulu.test",
    apiResource: "https://api.delulu.test",
    appBaseUrl: "https://app.delulu.test",
  })
);
const Reservations = PooledQuotaReservations.layer.pipe(
  Layer.provide([Config, Jobs])
);
// Disabled telemetry — BillingWebhookApplication now depends on ProductAnalytics
// (for the "became paid" event). With `enabled: false` it is a no-op.
const Telemetry = ProductAnalytics.layer.pipe(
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
);
const AppLayer = Layer.mergeAll(
  IdentityService.layer,
  Analytics,
  BillingService.layer,
  BillingReconciliation.layer,
  BillingWebhookApplication.layer.pipe(Layer.provide([Telemetry, Jobs])),
  BillingOwnerTransfers.layer,
  Reservations
).pipe(Layer.provideMerge(Pg));

describe("M4 analytics and billing services", () => {
  it("invalidates versioned operational counts after a post write", async () => {
    const program = Effect.gen(function* () {
      const identity = yield* IdentityService;
      const analytics = yield* AnalyticsService;
      const sql = yield* SqlClient.SqlClient;
      const resolved = yield* identity.resolve({
        sub: `analytics_${crypto.randomUUID()}`,
      });
      const workspaceId = resolved.personalWorkspace!.id;
      const members = yield* sql<{
        id: string;
      }>`SELECT id FROM workspace_members
        WHERE workspace_id = ${workspaceId} AND user_id = ${resolved.user.id}`;
      const postId = `post_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
      yield* sql`INSERT INTO posts
        (id, workspace_id, status, content, created_by_member_id, source)
        VALUES (${postId}, ${workspaceId}, 'draft',
          ${JSON.stringify({ groups: [{ id: "post_group_aaaaaaaaaaaa", isDefault: true, segments: [] }] })}::jsonb,
          ${members[0]!.id}, 'app')`;
      const before = yield* analytics.operational(workspaceId);
      yield* sql`UPDATE posts SET status = 'published', published_at = now()
        WHERE id = ${postId}`;
      yield* analytics.invalidate(workspaceId);
      const after = yield* analytics.operational(workspaceId);
      return { before, after };
    });
    const { before, after } = await Effect.runPromise(
      program.pipe(Effect.provide(AppLayer))
    );
    expect(before.counts.drafts).toBe(1);
    expect(after.counts.published).toBe(1);
    expect(after.statsVersion).toBeGreaterThan(before.statsVersion);
    expect(after.streak.currentDays).toBe(1);
  });

  it("applies normalized billing webhooks idempotently", async () => {
    const program = Effect.gen(function* () {
      const identity = yield* IdentityService;
      const webhook = yield* BillingWebhookApplication;
      const billing = yield* BillingService;
      const sql = yield* SqlClient.SqlClient;
      const resolved = yield* identity.resolve({
        sub: `billing_${crypto.randomUUID()}`,
      });
      const event = {
        _tag: "SubscriptionChanged" as const,
        eventId: `event_${crypto.randomUUID()}`,
        billingOwnerUserId: resolved.user.id,
        providerCustomerId: `customer_${crypto.randomUUID()}`,
        providerSubscriptionId: `subscription_${crypto.randomUUID()}`,
        plan: "ECHO",
        status: "active",
        currentPeriodStart: "2026-07-01T00:00:00.000Z",
        currentPeriodEnd: "2026-08-01T00:00:00.000Z",
        addons: {},
      };
      const first = yield* webhook.apply(event);
      const second = yield* webhook.apply(event);
      yield* sql`UPDATE subscriptions SET monthly_posts = 5,
        api_requests_per_month = 7, dms_sent = 9, transcriptions_used = 3
        WHERE billing_owner_user_id = ${resolved.user.id}`;
      yield* webhook.apply({
        ...event,
        eventId: `event_${crypto.randomUUID()}`,
        currentPeriodStart: "2026-08-01T00:00:00.000Z",
        currentPeriodEnd: "2026-09-01T00:00:00.000Z",
      });
      yield* webhook.apply({
        _tag: "TransactionChanged",
        eventId: `event_${crypto.randomUUID()}`,
        billingOwnerUserId: resolved.user.id,
        providerTransactionId: `transaction_${crypto.randomUUID()}`,
        amountMinor: 499,
        currency: "USD",
        status: "succeeded",
        metadata: { source: "test" },
      });
      const subscription = yield* billing.subscription(resolved.user.id);
      const usage = yield* billing.usage(resolved.user.id);
      const transactions = yield* billing.transactions({
        billingOwnerUserId: resolved.user.id,
        limit: 20,
        offset: 0,
      });
      return { first, second, subscription, usage, transactions };
    });
    const result = await Effect.runPromise(
      program.pipe(Effect.provide(AppLayer))
    );
    expect(result.first.applied).toBe(true);
    expect(result.second.applied).toBe(false);
    expect(result.subscription.plan).toBe("ECHO");
    expect(result.subscription.addons).toEqual({});
    expect(result.usage.usage.monthlyPosts).toBe(0);
    expect(result.usage.usage.dmsSent).toBe(0);
    expect(result.transactions.data[0]?.amountMinor).toBe(499);
  });

  it("does not let an older provider event roll subscription state backward", async () => {
    const program = Effect.gen(function* () {
      const identity = yield* IdentityService;
      const webhook = yield* BillingWebhookApplication;
      const billing = yield* BillingService;
      const resolved = yield* identity.resolve({
        sub: `billing_order_${crypto.randomUUID()}`,
      });
      const base = {
        _tag: "SubscriptionChanged" as const,
        billingOwnerUserId: resolved.user.id,
        providerCustomerId: `customer_${crypto.randomUUID()}`,
        providerSubscriptionId: `subscription_${crypto.randomUUID()}`,
        plan: "ECHO",
        currentPeriodStart: "2026-07-01T00:00:00.000Z",
        currentPeriodEnd: "2026-08-01T00:00:00.000Z",
      };
      yield* webhook.apply({
        ...base,
        eventId: `event_${crypto.randomUUID()}`,
        providerEventType: "subscription.active",
        providerOccurredAt: "2026-07-10T00:00:00.000Z",
        status: "active",
      });
      const stale = yield* webhook.apply({
        ...base,
        eventId: `event_${crypto.randomUUID()}`,
        providerEventType: "subscription.expired",
        providerOccurredAt: "2026-07-09T00:00:00.000Z",
        status: "expired",
      });
      return {
        stale,
        subscription: yield* billing.subscription(resolved.user.id),
      };
    });
    const result = await Effect.runPromise(
      program.pipe(Effect.provide(AppLayer))
    );
    expect(result.stale.applied).toBe(false);
    expect(result.stale.stale).toBe(true);
    expect(result.subscription.status).toBe("active");
  });

  it("reserves pooled quota transactionally before committing usage", async () => {
    const program = Effect.gen(function* () {
      const identity = yield* IdentityService;
      const reservations = yield* PooledQuotaReservations;
      const billing = yield* BillingService;
      const resolved = yield* identity.resolve({
        sub: `reservation_${crypto.randomUUID()}`,
      });
      yield* provisionPaidSubscription(resolved.user.id, "FREE");
      const first = yield* reservations.reserve({
        id: `quota_reservation_${crypto.randomUUID()}`,
        workspaceId: resolved.personalWorkspace!.id,
        billingOwnerUserId: resolved.user.id,
        resource: "monthlyPosts",
        amount: 10,
        idempotencyKey: `quota:${crypto.randomUUID()}`,
      });
      const overLimit = yield* reservations
        .reserve({
          id: `quota_reservation_${crypto.randomUUID()}`,
          workspaceId: resolved.personalWorkspace!.id,
          billingOwnerUserId: resolved.user.id,
          resource: "monthlyPosts",
          amount: 1,
          idempotencyKey: `quota:${crypto.randomUUID()}`,
        })
        .pipe(Effect.result);
      yield* reservations.commit(first.id);
      const usage = yield* billing.usage(resolved.user.id);
      return { overLimit, usage };
    });
    const result = await Effect.runPromise(
      program.pipe(Effect.provide(AppLayer))
    );
    expect(result.overLimit._tag).toBe("Failure");
    expect(result.usage.usage.monthlyPosts).toBe(10);
  });

  it("serializes concurrent pooled quota reservations at the plan boundary", async () => {
    const program = Effect.gen(function* () {
      const identity = yield* IdentityService;
      const reservations = yield* PooledQuotaReservations;
      const resolved = yield* identity.resolve({
        sub: `reservation_race_${crypto.randomUUID()}`,
      });
      yield* provisionPaidSubscription(resolved.user.id, "FREE");
      return yield* Effect.all(
        Array.from({ length: 20 }, (_, index) =>
          reservations
            .reserve({
              id: `quota_reservation_${crypto.randomUUID()}`,
              workspaceId: resolved.personalWorkspace!.id,
              billingOwnerUserId: resolved.user.id,
              resource: "monthlyPosts",
              amount: 1,
              idempotencyKey: `quota-race:${index}:${crypto.randomUUID()}`,
            })
            .pipe(Effect.result)
        ),
        { concurrency: "unbounded" }
      );
    });
    const results = await Effect.runPromise(
      program.pipe(Effect.provide(AppLayer))
    );
    expect(results.filter((result) => result._tag === "Success")).toHaveLength(
      10
    );
    expect(results.filter((result) => result._tag === "Failure")).toHaveLength(
      10
    );
  });

  it("reconciles drifted counters from authoritative workspace rows", async () => {
    const program = Effect.gen(function* () {
      const identity = yield* IdentityService;
      const reconciliation = yield* BillingReconciliation;
      const billing = yield* BillingService;
      const sql = yield* SqlClient.SqlClient;
      const resolved = yield* identity.resolve({
        sub: `reconcile_${crypto.randomUUID()}`,
      });
      yield* provisionPaidSubscription(resolved.user.id);
      yield* sql`UPDATE subscriptions SET monthly_posts = 99,
        social_accounts = 88, media_storage_bytes = 77,
        transcriptions_used = 66
        WHERE billing_owner_user_id = ${resolved.user.id}`;
      const result = yield* reconciliation.run({
        billingOwnerUserId: resolved.user.id,
      });
      const usage = yield* billing.usage(resolved.user.id);
      return { result, usage };
    });
    const { result, usage } = await Effect.runPromise(
      program.pipe(Effect.provide(AppLayer))
    );
    expect(result.subscriptionsUpdated).toBe(1);
    expect(usage.usage.monthlyPosts).toBe(0);
    expect(usage.usage.socialAccounts).toBe(0);
    expect(usage.usage.mediaStorageBytes).toBe(0);
    expect(usage.usage.transcriptionsUsed).toBe(0);
  });

  it("repoints billing only after the eligible target accepts", async () => {
    const program = Effect.gen(function* () {
      const identity = yield* IdentityService;
      const webhook = yield* BillingWebhookApplication;
      const transfers = yield* BillingOwnerTransfers;
      const sql = yield* SqlClient.SqlClient;
      const payer = yield* identity.resolve({
        sub: `payer_${crypto.randomUUID()}`,
      });
      const target = yield* identity.resolve({
        sub: `target_${crypto.randomUUID()}`,
      });
      const workspaceId = payer.personalWorkspace!.id;
      yield* sql`INSERT INTO workspace_members (id, workspace_id, user_id, role)
        VALUES (${`member_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`},
          ${workspaceId}, ${target.user.id}, 'viewer')`;
      yield* webhook.apply({
        _tag: "SubscriptionChanged",
        eventId: `event_${crypto.randomUUID()}`,
        billingOwnerUserId: target.user.id,
        providerCustomerId: `customer_${crypto.randomUUID()}`,
        providerSubscriptionId: `subscription_${crypto.randomUUID()}`,
        plan: "ECHO",
        status: "active",
        currentPeriodStart: null,
        currentPeriodEnd: null,
      });
      const requested = yield* transfers.request({
        workspaceId,
        actorUserId: payer.user.id,
        actorRole: "viewer",
        toUserId: target.user.id,
      });
      const accepted = yield* transfers.accept({
        workspaceId,
        transferId: requested.id,
        actorUserId: target.user.id,
      });
      const workspace = yield* sql<{ billingOwnerUserId: string }>`SELECT
        billing_owner_user_id FROM workspaces WHERE id = ${workspaceId}`;
      return { accepted, billingOwnerUserId: workspace[0]!.billingOwnerUserId };
    });
    const result = await Effect.runPromise(
      program.pipe(Effect.provide(AppLayer))
    );
    expect(result.accepted.status).toBe("accepted");
    expect(result.billingOwnerUserId).toBe(result.accepted.toUserId);
  });

  it("allows exactly one winner when acceptance races cancellation", async () => {
    const program = Effect.gen(function* () {
      const identity = yield* IdentityService;
      const transfers = yield* BillingOwnerTransfers;
      const webhook = yield* BillingWebhookApplication;
      const sql = yield* SqlClient.SqlClient;
      const payer = yield* identity.resolve({
        sub: `payer_race_${crypto.randomUUID()}`,
      });
      const target = yield* identity.resolve({
        sub: `target_race_${crypto.randomUUID()}`,
      });
      const workspaceId = payer.personalWorkspace!.id;
      yield* sql`INSERT INTO workspace_members (id, workspace_id, user_id, role)
        VALUES (${`member_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`},
          ${workspaceId}, ${target.user.id}, 'viewer')`;
      yield* webhook.apply({
        _tag: "SubscriptionChanged",
        eventId: `event_${crypto.randomUUID()}`,
        billingOwnerUserId: target.user.id,
        providerCustomerId: `customer_${crypto.randomUUID()}`,
        providerSubscriptionId: `subscription_${crypto.randomUUID()}`,
        plan: "ECHO",
        status: "active",
        currentPeriodStart: null,
        currentPeriodEnd: null,
      });
      const requested = yield* transfers.request({
        workspaceId,
        actorUserId: payer.user.id,
        actorRole: "owner",
        toUserId: target.user.id,
      });
      const outcomes = yield* Effect.all(
        [
          transfers.accept({
            workspaceId,
            transferId: requested.id,
            actorUserId: target.user.id,
          }),
          transfers.cancel({
            workspaceId,
            transferId: requested.id,
            actorUserId: payer.user.id,
          }),
        ].map((effect) => effect.pipe(Effect.result)),
        { concurrency: "unbounded" }
      );
      const rows = yield* sql<{ status: string }>`SELECT status
        FROM billing_owner_transfers WHERE id = ${requested.id}`;
      return { outcomes, status: rows[0]?.status };
    });
    const result = await Effect.runPromise(
      program.pipe(Effect.provide(AppLayer))
    );
    expect(
      result.outcomes.filter((outcome) => outcome._tag === "Success")
    ).toHaveLength(1);
    expect(["accepted", "cancelled"]).toContain(result.status);
  });
});

it("isolates warm insights across disconnect, reconnect, expiry and an in-flight credential change", async () => {
  const cache = new Map<string, string>();
  let calls = 0;
  let mediaCalls = 0;
  let changeDuringRead = false;
  let removeDuringRead: string | undefined;
  let failPeriod = false;
  let refreshChange: "profile" | "target" | "manager" | "token" | undefined;
  let failure: AnalyticsProviderError | null = null;
  let reject = false;
  const events: EnqueueJob[] = [];
  const enrolled = new Set<string>();
  const service = AnalyticsService.layer.pipe(
    Layer.provide(
      Layer.succeed(JobService, {
        enqueue: (job) =>
          Effect.sync(() => {
            if (reject) {
              throw new Error("Scheduler unavailable");
            }
            events.push(job);
            return "job";
          }),
        cancel: () => Effect.void,
      })
    ),
    Layer.provide([
      storedAnalytics(cache),
      Layer.effect(
        LiveInsightsProvider,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          return LiveInsightsProvider.of({
            xAnalyticsEnabled: false,
            refreshGrant: (_workspaceId, id) =>
              Effect.gen(function* () {
                if (!refreshChange) {
                  return yield* Effect.die("Unexpected grant refresh");
                }
                const metadata =
                  refreshChange === "target"
                    ? { linkedinTargetType: "member" }
                    : refreshChange === "manager"
                      ? { googleBusinessAccount: "accounts/456" }
                      : {};
                yield* sql`UPDATE connections SET access_token='rotated',expires_at=now()+interval '1 day',
                profile_id=CASE WHEN ${refreshChange === "profile"} THEN ${crypto.randomUUID()} ELSE profile_id END,
                metadata=metadata || ${JSON.stringify(metadata)}::jsonb WHERE id=${id}`.pipe(
                  Effect.orDie
                );
              }),
            fetchPeriod: ({ since, until }) =>
              failPeriod && failure
                ? Effect.fail(failure)
                : Effect.succeed({
                    since,
                    until,
                    points: [],
                    totals: {
                      impressions: ++calls,
                      reach: 0,
                      profileViews: 0,
                      followersGained: 0,
                      engagements: 0,
                    },
                  }),
            fetchRecentMedia: ({ connectionId, deliveries }) =>
              Effect.gen(function* () {
                mediaCalls++;
                if (failure) {
                  return yield* failure;
                }
                if (changeDuringRead) {
                  yield* sql`UPDATE connections SET access_token='changed' WHERE id=${connectionId}`.pipe(
                    Effect.orDie
                  );
                }
                if (removeDuringRead) {
                  yield* sql`UPDATE posts SET deleted_at=now() WHERE id=${removeDuringRead}`.pipe(
                    Effect.orDie
                  );
                }
                if (deliveries) {
                  return deliveries.map((item) => {
                    expect(Object.keys(item).sort()).toEqual([
                      "id",
                      "publishedAt",
                    ]);
                    return {
                      ...item,
                      caption: null,
                      mediaType: "POST",
                      permalink: null,
                      impressions: 0,
                      reach: null,
                      engagements: 0,
                    };
                  });
                }
                return ["missing", "confirmed"].map((id) => ({
                  id,
                  caption: null,
                  mediaType: "IMAGE",
                  permalink: null,
                  publishedAt: "2026-01-01T00:00:00Z",
                  impressions: 0,
                  reach: null,
                  engagements: id === "confirmed" ? 0 : null,
                }));
              }),
          });
        })
      ),
    ])
  );
  const layer = Layer.mergeAll(
    IdentityService.layer,
    service,
    Layer.succeed(WorkspaceWebhookConfig, {
      workspaceIds: new Set<string>(),
      analyticsWorkspaceIds: enrolled,
      token: undefined,
    })
  ).pipe(Layer.provideMerge(Pg));
  await Effect.runPromise(
    Effect.gen(function* () {
      const identity = yield* IdentityService;
      const owner = yield* identity.resolve({ sub: crypto.randomUUID() });
      const workspaceId = owner.personalWorkspace!.id;
      const analytics = yield* AnalyticsService;
      const sql = yield* SqlClient.SqlClient;
      const connectionId = crypto.randomUUID();
      yield* sql`INSERT INTO connections(id,workspace_id,profile_id,platform,access_token) VALUES(${connectionId},${workspaceId},${connectionId},'INSTAGRAM','unused')`;
      enrolled.add(workspaceId);
      const load = () =>
        analytics.insights({ workspaceId, connectionId, windowDays: 7 });
      const denied = () =>
        load().pipe(
          Effect.result,
          Effect.map((result) =>
            expect(result).toMatchObject({
              _tag: "Failure",
              failure: { _tag: "NotFoundError" },
            })
          )
        );
      expect((yield* load()).current.totals.impressions).toBe(1);
      expect((yield* load()).current.totals.impressions).toBe(1);
      expect(calls).toBe(2);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        workspaceId,
        payload: {
          _tag: "DeliverAnalyticsCompletion",
          connectionId,
          windowDays: 7,
        },
      });
      const postId = crypto.randomUUID();
      const targetId = crypto.randomUUID();
      yield* sql`INSERT INTO posts (id,workspace_id,status,content,created_by_member_id,source)
        SELECT ${postId},${workspaceId},'published','{"groups":[{"id":"group","isDefault":true,"segments":[]}]}',id,'app'
        FROM workspace_members WHERE workspace_id=${workspaceId} AND user_id=${owner.user.id}`;
      yield* sql`INSERT INTO post_targets(id,post_id,connection_id,group_id,status,platform_post_id,posted_at)
        VALUES (${targetId},${postId},${connectionId},'group','published','confirmed',now())`;
      expect((yield* load()).topPosts).toMatchObject([
        { id: "confirmed", engagements: 0, receipt: { postId, targetId } },
        { id: "missing", engagements: null, receipt: null },
      ]);
      const duplicatePost = crypto.randomUUID();
      const duplicateTarget = crypto.randomUUID();
      yield* sql`INSERT INTO posts (id,workspace_id,status,content,created_by_member_id,source)
        SELECT ${duplicatePost},workspace_id,status,content,created_by_member_id,source
        FROM posts WHERE id=${postId}`;
      yield* sql`INSERT INTO post_targets(id,post_id,connection_id,group_id,status,platform_post_id,posted_at)
        VALUES (${duplicateTarget},${duplicatePost},${connectionId},'group','published','confirmed',now())`;
      expect((yield* load()).topPosts[0]?.receipt).toBeNull();
      yield* sql`UPDATE posts SET deleted_at=now() WHERE id=${duplicatePost}`;
      expect((yield* load()).topPosts[0]?.receipt).toEqual({
        postId,
        targetId,
      });
      yield* sql`UPDATE posts SET deleted_at=now() WHERE id=${postId}`;
      expect((yield* load()).topPosts[0]?.receipt).toBeNull();
      expect(calls).toBe(2);
      yield* sql`UPDATE connections SET disconnected_at=now() WHERE id=${connectionId}`;
      yield* denied();
      yield* sql`UPDATE connections SET disconnected_at=NULL,expires_at=now()-interval '1 hour' WHERE id=${connectionId}`;
      yield* denied();
      yield* sql`UPDATE connections SET expires_at=NULL WHERE id=${connectionId}`;
      expect((yield* load()).current.totals.impressions).toBe(3);
      enrolled.delete(workspaceId);
      yield* analytics.insights({ workspaceId, connectionId, windowDays: 14 });
      enrolled.add(workspaceId);
      expect(mediaCalls).toBe(2);
      const stamp = (cachedAt: string) => {
        for (const [key, entry] of cache) {
          cache.set(key, JSON.stringify({ ...JSON.parse(entry), cachedAt }));
        }
      };
      const staleTime = new Date(Date.now() - 7_200_000).toISOString();
      stamp(staleTime);
      failure = new AnalyticsProviderError({
        message: "rate limited",
        retryable: true,
      });
      for (const period of [false, true]) {
        failPeriod = period;
        stamp(staleTime);
        expect((yield* load()).stale).toBe(true);
        for (const timestamp of [
          new Date(Date.now() - 86_400_000).toISOString(),
          new Date(Date.now() + 3_600_000).toISOString(),
          "invalid",
        ]) {
          stamp(timestamp);
          expect(yield* load().pipe(Effect.result)).toMatchObject({
            _tag: "Failure",
            failure: { message: "rate limited" },
          });
        }
      }
      failPeriod = false;
      stamp(staleTime);
      expect(events).toHaveLength(2);
      failure = new AnalyticsProviderError({
        message: "revoked",
        retryable: false,
      });
      expect(yield* load().pipe(Effect.result)).toMatchObject({
        _tag: "Failure",
        failure: { message: "revoked" },
      });
      failure = null;
      changeDuringRead = true;
      yield* denied();
      expect(events).toHaveLength(2);
      changeDuringRead = false;
      cache.clear();
      reject = true;
      expect((yield* load().pipe(Effect.exit))._tag).toBe("Failure");
      expect(cache.size).toBe(0);
      reject = false;
      yield* load();
      expect(events).toHaveLength(3);
      const beforeRefresh = { calls, mediaCalls, size: cache.size };
      for (const change of ["profile", "target", "manager", "token"] as const) {
        refreshChange = change;
        const platform = change === "manager" ? "GOOGLE_BUSINESS" : "LINKEDIN";
        const metadata =
          change === "manager"
            ? { googleBusinessAccount: "accounts/123" }
            : { linkedinTargetType: "organization" };
        yield* sql`UPDATE connections SET platform=${platform},metadata=${JSON.stringify(metadata)}::jsonb,
          refresh_token='refresh',expires_at=now()-interval '1 minute' WHERE id=${connectionId}`;
        if (change === "token") {
          yield* load();
          expect(events).toHaveLength(4);
          expect(calls).toBe(beforeRefresh.calls + 2);
        } else {
          yield* denied();
          expect(events).toHaveLength(3);
          expect({ calls, mediaCalls, size: cache.size }).toEqual(
            beforeRefresh
          );
        }
      }
      const original = yield* load();
      stamp(staleTime);
      const corrected = yield* load();
      expect(corrected.stale).toBe(false);
      expect(corrected.current.totals.impressions).toBeGreaterThan(
        original.current.totals.impressions!
      );
      const reads = { calls, mediaCalls };
      expect(yield* load()).toEqual(corrected);
      expect({ calls, mediaCalls }).toEqual(reads);
      expect(events).toHaveLength(5);

      // Deleting a ranked LinkedIn post during the provider read invalidates the report.
      const linkedPost = crypto.randomUUID();
      const linkedTarget = crypto.randomUUID();
      yield* sql`INSERT INTO posts (id,workspace_id,status,content,created_by_member_id,source)
        SELECT ${linkedPost},workspace_id,status,content,created_by_member_id,source FROM posts WHERE id=${postId}`;
      yield* sql`INSERT INTO post_targets(id,post_id,connection_id,group_id,status,platform_post_id,posted_at)
        VALUES (${linkedTarget},${linkedPost},${connectionId},'group','published','urn:li:share:1234',now())`;
      const beforeChange = [...cache.entries()];
      removeDuringRead = linkedPost;
      expect(yield* load().pipe(Effect.result)).toMatchObject({
        _tag: "Failure",
        failure: { _tag: "AnalyticsProviderError", retryable: true },
      });
      expect([...cache.entries()]).toEqual(beforeChange);
      expect(events).toHaveLength(5);
      removeDuringRead = undefined;
      expect((yield* load()).topPosts).toEqual([]);
      yield* sql`UPDATE posts SET deleted_at=NULL WHERE id=${linkedPost}`;
      const restored = yield* load();
      expect(restored.reporting).toMatchObject({
        workspaceId,
        connectionId,
        windowDays: 7,
      });
      expect(restored.topPosts).toMatchObject([
        {
          id: "urn:li:share:1234",
          engagements: 0,
          receipt: { postId: linkedPost, targetId: linkedTarget },
        },
      ]);
      expect(events).toHaveLength(6);
      expect(JSON.stringify([...cache.entries()])).not.toContain(linkedTarget);
      expect(yield* load()).toEqual(restored);
      expect(events).toHaveLength(6);
    }).pipe(Effect.provide(layer))
  );
});

it("keeps operational cached counts bound to the requested workspace and version", async () => {
  const cache = new Map<string, string>();
  const layer = Layer.merge(
    IdentityService.layer,
    AnalyticsService.layer.pipe(
      Layer.provide([storedAnalytics(cache), Provider, Jobs])
    )
  ).pipe(Layer.provideMerge(Pg));
  await Effect.runPromise(
    Effect.gen(function* () {
      const identity = yield* IdentityService;
      const workspaceId = (yield* identity.resolve({
        sub: crypto.randomUUID(),
      })).personalWorkspace!.id;
      const analytics = yield* AnalyticsService;
      const expected = yield* analytics.operational(workspaceId);
      const [key, raw] = [...cache].find(
        ([, value]) => JSON.parse(value).value
      )!;
      for (const mismatch of [
        { workspaceId: "another" },
        { statsVersion: expected.statsVersion + 1 },
      ]) {
        cache.set(
          key,
          JSON.stringify({ value: { ...JSON.parse(raw).value, ...mismatch } })
        );
        expect(yield* analytics.operational(workspaceId)).toMatchObject({
          workspaceId,
          statsVersion: expected.statsVersion,
        });
      }
    }).pipe(Effect.provide(layer))
  );
});

it("rejects misplaced report components even as stale fallback and repairs only the affected entries", async () => {
  const cache = new Map<string, string>();
  let invalidData:
    | "total"
    | "daily"
    | "ranking"
    | "duplicate"
    | "timestamp"
    | "embedded"
    | undefined;
  let periods = 0;
  let rankings = 0;
  let throttled = false;
  let drift: "range" | "timestamp" | "duplicate" | "outside" | undefined;
  const provider = Layer.succeed(LiveInsightsProvider, {
    xAnalyticsEnabled: false,
    refreshGrant: () => Effect.die("Unexpected refresh"),
    fetchPeriod: ({ since, until }) => {
      periods++;
      if (throttled) {
        return Effect.fail(
          new AnalyticsProviderError({ message: "limited", retryable: true })
        );
      }
      const totals = {
        impressions: periods,
        engagements: 0,
        reach: null,
        profileViews: null,
        followersGained: null,
      };
      const dates =
        drift === "timestamp"
          ? [since + "T00:00:00Z"]
          : drift === "duplicate"
            ? [since, since]
            : drift === "outside"
              ? [until]
              : [since];
      const period = {
        since: drift === "range" ? "2001-01-01" : since,
        until,
        points: dates.map((date) => ({
          date,
          ...totals,
          engagements: invalidData === "daily" ? -1 : 0,
        })),
        totals: {
          ...totals,
          impressions:
            invalidData === "total"
              ? Number.MAX_SAFE_INTEGER + 1
              : totals.impressions,
        },
      };
      return Effect.succeed(
        invalidData === "embedded"
          ? {
              period,
              media: [
                {
                  id: "broken",
                  publishedAt: "2026-01-01T00:00:00Z",
                  mediaType: "IMAGE",
                  caption: null,
                  permalink: null,
                  reach: null,
                  engagements: 0.5,
                  impressions: 0,
                },
              ],
            }
          : period
      );
    },
    fetchRecentMedia: ({ connectionId }) => {
      rankings++;
      const item = {
        id: connectionId,
        caption: null,
        mediaType: "IMAGE",
        publishedAt:
          invalidData === "timestamp" ? "not-a-date" : "2026-01-01T00:00:00Z",
        permalink: null,
        impressions: 1,
        engagements: invalidData === "ranking" ? 1.5 : 1,
        reach: null,
      };
      return Effect.succeed(
        invalidData === "duplicate" ? [item, item] : [item]
      );
    },
  });
  const layer = Layer.merge(
    IdentityService.layer,
    AnalyticsService.layer.pipe(
      Layer.provide([storedAnalytics(cache), provider, Jobs])
    )
  ).pipe(Layer.provideMerge(Pg));
  await Effect.runPromise(
    Effect.gen(function* () {
      const identity = yield* IdentityService;
      const workspaceId = (yield* identity.resolve({
        sub: crypto.randomUUID(),
      })).personalWorkspace!.id;
      const analytics = yield* AnalyticsService;
      const sql = yield* SqlClient.SqlClient;
      const first = crypto.randomUUID();
      const other = crypto.randomUUID();
      const load = (connectionId: string) =>
        analytics.insights({ workspaceId, connectionId, windowDays: 7 });
      for (const id of [first, other]) {
        yield* sql`INSERT INTO connections(id,workspace_id,profile_id,platform,access_token) VALUES(${id},${workspaceId},${id},'INSTAGRAM','unused')`;
        yield* load(id);
      }
      const report = yield* load(first);
      expect([periods, rankings]).toEqual([4, 2]);
      const entries = [...cache];
      const keyFor = (id: string, media: boolean) =>
        entries.find(
          ([key, raw]) =>
            key.includes(id) &&
            (media
              ? Array.isArray(JSON.parse(raw).value)
              : JSON.parse(raw).value.since === report.current.since)
        )![0];
      const current = keyFor(first, false);
      const ranking = keyFor(first, true);
      const otherPeriod = cache.get(keyFor(other, false))!;
      cache.set(current, otherPeriod);
      cache.set(ranking, cache.get(keyFor(other, true))!);
      const repaired = yield* load(first);
      expect(repaired.topPosts[0]?.id).toBe(first);
      expect(repaired.current.totals.impressions).toBe(5);
      expect(repaired.previous).toEqual(report.previous);
      expect([periods, rankings]).toEqual([5, 3]);
      expect(yield* load(first)).toEqual(repaired);
      expect([periods, rankings]).toEqual([5, 3]);
      cache.set(
        current,
        JSON.stringify({
          ...JSON.parse(otherPeriod),
          cachedAt: new Date(Date.now() - 7_200_000).toISOString(),
        })
      );
      throttled = true;
      expect(yield* Effect.result(load(first))).toMatchObject({
        failure: { message: "limited" },
      });
      throttled = false;
      for (const invalid of [
        "range",
        "timestamp",
        "duplicate",
        "outside",
      ] as const) {
        drift = invalid;
        const before = new Map(cache);
        expect(yield* Effect.result(load(first))).toMatchObject({
          failure: { retryable: false },
        });
        expect(cache).toEqual(before);
      }
      drift = undefined;
      const wrong = JSON.parse(entries.find(([key]) => key === current)![1]);
      wrong.value.until = "2000-01-01";
      cache.set(current, JSON.stringify(wrong));
      expect((yield* load(first)).current.until).toBe(report.current.until);
      expect([periods, rankings]).toEqual([11, 3]);
      const damaged = JSON.parse(cache.get(current)!);
      damaged.value.totals.impressions = -1;
      cache.set(current, JSON.stringify(damaged));
      const duplicate = JSON.parse(cache.get(ranking)!);
      duplicate.value.push(duplicate.value[0]);
      cache.set(ranking, JSON.stringify(duplicate));
      const fixed = yield* load(first);
      expect(fixed.current.totals.impressions).toBe(12);
      expect(fixed.topPosts).toHaveLength(1);
      expect([periods, rankings]).toEqual([12, 4]);
      cache.clear();
      for (const issue of [
        "total",
        "daily",
        "ranking",
        "timestamp",
        "duplicate",
        "embedded",
      ] as const) {
        invalidData = issue;
        expect(yield* load(first).pipe(Effect.result), issue).toMatchObject({
          failure: { retryable: false },
        });
        expect(cache.size).toBe(0);
      }
    }).pipe(Effect.provide(layer))
  );
});
