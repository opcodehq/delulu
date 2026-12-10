/**
 * Local measurement of API-key request quota admission against a disposable
 * database: `DATABASE_URL=... tsx scripts/bench-api-request-quota.ts [total] [concurrency]`.
 * Prints wall time, per-request latency percentiles and rows written.
 */
import { makePostgresTypes } from "@delulu/db/postgres-types";
import { PgClient } from "@effect/sql-pg";
import { Effect, String as EffectString, Layer, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { AuthConfig } from "../src/config";
import { DeploymentConfig } from "../src/deployment";
import { EntitlementPolicy } from "../src/entitlements";
import { IdentityService } from "../src/identity";
import { JobService } from "../src/jobs";
import { QuotaGuard } from "../src/quota";
import { PooledQuotaReservations } from "../src/quota-reservations";

const total = Number(process.argv[2] ?? 500);
const concurrency = Number(process.argv[3] ?? 50);
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("DATABASE_URL must point at a disposable database");
}
const config = Layer.succeed(
  AuthConfig,
  AuthConfig.of({
    clerkIssuer: "",
    clerkJwtKey: "",
    asIssuer: "https://api.example.test",
    apiResource: "https://api.example.test",
    appBaseUrl: "https://app.example.test",
  })
);
const jobs = Layer.succeed(
  JobService,
  JobService.of({
    enqueue: () => Effect.succeed("unused"),
    cancel: () => Effect.void,
  })
);
const policy = EntitlementPolicy.layer.pipe(
  Layer.provide(
    DeploymentConfig.layer({
      mode: "hosted",
      registrationEnabled: true,
      version: "bench",
      communityApiRatePerMinute: 120,
    })
  )
);
const app = Layer.mergeAll(
  IdentityService.layer,
  QuotaGuard.layer.pipe(
    Layer.provide([
      config,
      policy,
      PooledQuotaReservations.layer.pipe(Layer.provide([config, jobs])),
    ])
  )
).pipe(
  Layer.provideMerge(
    PgClient.layer({
      types: makePostgresTypes(),
      url: Redacted.make(databaseUrl),
      maxConnections: concurrency,
      transformQueryNames: EffectString.camelToSnake,
      transformResultNames: EffectString.snakeToCamel,
      transformJson: false,
    })
  )
);

const percentile = (sorted: readonly number[], p: number) =>
  sorted[Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))]!;

const program = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const quota = yield* QuotaGuard;
  const owner = yield* (yield* IdentityService).resolve({
    sub: `bench_${crypto.randomUUID()}`,
  });
  const workspaceId = owner.personalWorkspace!.id;
  yield* sql`INSERT INTO subscriptions (id, billing_owner_user_id, provider_subscription_id, plan, status, current_period_start, current_period_end)
    VALUES (${crypto.randomUUID()}, ${owner.user.id}, ${crypto.randomUUID()}, 'VIBE', 'active', now(), now() + interval '1 month')`;
  const admit = Effect.suspend(() => {
    const started = performance.now();
    return quota
      .admitApiRequest(workspaceId)
      .pipe(Effect.map(() => performance.now() - started));
  });
  yield* Effect.all(
    Array.from({ length: concurrency }, () => admit),
    {
      concurrency,
    }
  );
  const reservationsBefore = yield* sql<{
    count: string;
  }>`SELECT count(*)::text AS count FROM quota_reservations r JOIN workspaces w ON w.billing_account_id = r.billing_account_id WHERE w.id = ${workspaceId}`;
  const started = performance.now();
  const latencies = yield* Effect.all(
    Array.from({ length: total }, () => admit),
    { concurrency }
  );
  const wall = performance.now() - started;
  const rows = yield* sql<{
    used: string;
    reservations: string;
  }>`SELECT s.api_requests_per_month::text AS used, (SELECT count(*) FROM quota_reservations r WHERE r.billing_account_id = s.billing_account_id)::text AS reservations FROM subscriptions s JOIN workspaces w ON w.billing_account_id = s.billing_account_id WHERE w.id = ${workspaceId}`;
  const sorted = latencies.toSorted((a, b) => a - b);
  console.log(
    JSON.stringify({
      total,
      concurrency,
      wallMs: Math.round(wall),
      requestsPerSecond: Math.round((total / wall) * 1000),
      p50Ms: Number(percentile(sorted, 50).toFixed(2)),
      p95Ms: Number(percentile(sorted, 95).toFixed(2)),
      p99Ms: Number(percentile(sorted, 99).toFixed(2)),
      counter: Number(rows[0]?.used),
      reservationRowsWritten:
        Number(rows[0]?.reservations) - Number(reservationsBefore[0]?.count),
    })
  );
});

Effect.runPromise(program.pipe(Effect.provide(app))).then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  }
);
