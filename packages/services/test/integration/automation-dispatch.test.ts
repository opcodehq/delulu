import { makePostgresTypes } from "@delulu/db/postgres-types";
import { PgClient } from "@effect/sql-pg";
import { Effect, String as EffectString, Layer, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { describe, expect, it } from "vitest";
import { DeploymentConfig } from "../../src/deployment";
import {
  DmDispatchService,
  ProviderDmError,
  ProviderDmService,
} from "../../src/dm-dispatch";
import { EntitlementPolicy } from "../../src/entitlements";
import { IdentityService } from "../../src/identity";
import { QuotaGuard } from "../../src/quota";
import { PooledQuotaReservations } from "../../src/quota-reservations";
import { requestFingerprint } from "../../src/request-fingerprint";
import { provisionPaidSubscription } from "./paid-subscription";
import { productTestAuthConfig, productTestJobs } from "./product-policy";

const Pg = PgClient.layer({
  types: makePostgresTypes(),
  url: Redacted.make(
    process.env.DATABASE_URL ?? "postgres://delulu:delulu@localhost:5432/delulu"
  ),
  transformQueryNames: EffectString.camelToSnake,
  transformResultNames: EffectString.snakeToCamel,
  transformJson: true,
});

const layerFor = (send: ProviderDmService["Type"]["send"]) => {
  const Provider = Layer.succeed(
    ProviderDmService,
    ProviderDmService.of({ send })
  );
  const Entitlements = EntitlementPolicy.layer.pipe(
    Layer.provide(
      DeploymentConfig.layer({
        mode: "hosted",
        registrationEnabled: true,
        version: "test",
        communityApiRatePerMinute: 120,
      })
    )
  );
  const Reservations = PooledQuotaReservations.layer.pipe(
    Layer.provide([productTestAuthConfig, productTestJobs])
  );
  const Quota = QuotaGuard.layer.pipe(
    Layer.provide([productTestAuthConfig, Entitlements, Reservations])
  );
  const Dispatch = DmDispatchService.layer.pipe(
    Layer.provide([Quota, Reservations]),
    Layer.provide(Provider),
    Layer.provide(Entitlements)
  );
  return Layer.mergeAll(IdentityService.layer, Dispatch).pipe(
    Layer.provideMerge(Pg)
  );
};

const seededInput = Effect.gen(function* () {
  const identity = yield* IdentityService;
  const sql = yield* SqlClient.SqlClient;
  const resolved = yield* identity.resolve({
    sub: `automation_dispatch_${crypto.randomUUID()}`,
  });
  const workspaceId = resolved.personalWorkspace!.id;
  yield* provisionPaidSubscription(resolved.user.id);
  const connectionId = `connection_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const automationId = `automation_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
  yield* sql`INSERT INTO connections
    (id, workspace_id, platform, profile_id, access_token, cipher_version)
    VALUES (${connectionId}, ${workspaceId}, 'INSTAGRAM',
      ${`profile_${crypto.randomUUID()}`}, 'opaque', 'v1')`;
  yield* sql`INSERT INTO automations
    (id, workspace_id, connection_id, platform, category, name)
    VALUES (${automationId}, ${workspaceId}, ${connectionId}, 'instagram',
      'comment', 'Dispatch integration')`;
  return {
    provider: "meta" as const,
    eventId: `event_${crypto.randomUUID()}`,
    automationId,
    stepId: "step_1",
    connectionId,
    recipientId: `recipient_${crypto.randomUUID()}`,
    message: "Hello",
    buttons: [],
    billingOwnerUserId: resolved.user.id,
  };
});

describe("automation DM dispatch", () => {
  it("sends exactly once and commits quota atomically", async () => {
    let sends = 0;
    const layer = layerFor(() => {
      sends += 1;
      return Effect.succeed({ messageId: `message_${sends}` });
    });
    const program = Effect.gen(function* () {
      const dispatch = yield* DmDispatchService;
      const sql = yield* SqlClient.SqlClient;
      const input = yield* seededInput;
      const first = yield* dispatch.sendOnce(input);
      const duplicate = yield* dispatch.sendOnce(input);
      const counters = yield* sql<{ sent: string; reserved: string }>`SELECT
        dms_sent::text AS sent, dms_reserved::text AS reserved
        FROM subscriptions
        WHERE billing_owner_user_id = ${input.billingOwnerUserId}`;
      return { first, duplicate, counters: counters[0] };
    });
    const result = await Effect.runPromise(program.pipe(Effect.provide(layer)));
    expect(result.first._tag).toBe("Sent");
    expect(result.duplicate._tag).toBe("Duplicate");
    expect(sends).toBe(1);
    expect(result.counters).toEqual({ sent: "1", reserved: "0" });
  });

  it.each([
    ["not_sent" as const, "failed", "0"],
    ["unknown" as const, "ambiguous", "1"],
  ])("records provider %s failures without leaving quota reserved", async (deliveryState, expectedStatus, expectedSent) => {
    const layer = layerFor(() =>
      Effect.fail(
        new ProviderDmError({
          message: "provider timeout",
          retryable: true,
          deliveryState,
        })
      )
    );
    const program = Effect.gen(function* () {
      const dispatch = yield* DmDispatchService;
      const sql = yield* SqlClient.SqlClient;
      const input = yield* seededInput;
      const outcome = yield* dispatch.sendOnce(input).pipe(Effect.result);
      const rows = yield* sql<{
        status: string;
        sent: string;
        reserved: string;
      }>`SELECT d.status, s.dms_sent::text AS sent,
          s.dms_reserved::text AS reserved
          FROM automation_dm_dispatches d
          JOIN automations a ON a.id = d.automation_id
          JOIN workspaces w ON w.id = a.workspace_id
          JOIN subscriptions s ON s.billing_owner_user_id = w.billing_owner_user_id
          WHERE d.event_id = ${input.eventId}`;
      return { outcome, row: rows[0] };
    });
    const result = await Effect.runPromise(program.pipe(Effect.provide(layer)));
    expect(result.outcome._tag).toBe("Failure");
    expect(result.row).toEqual({
      status: expectedStatus,
      sent: expectedSent,
      reserved: "0",
    });
  });
});

describe("durable DM capacity and request identity", () => {
  it("allows one actual provider call for concurrent duplicate deliveries", async () => {
    let calls = 0;
    const layer = layerFor(() =>
      Effect.gen(function* () {
        calls++;
        yield* Effect.sleep("20 millis");
        return { messageId: "confirmed" };
      })
    );
    await Effect.runPromise(
      Effect.gen(function* () {
        const input = yield* seededInput;
        const dispatch = yield* DmDispatchService;
        const outcomes = yield* Effect.all(
          Array.from({ length: 8 }, () =>
            dispatch.sendOnce(input).pipe(Effect.result)
          ),
          { concurrency: "unbounded" }
        );
        expect(
          outcomes.some(
            (r) => r._tag === "Success" && r.success._tag === "Sent"
          )
        ).toBe(true);
        expect(calls).toBe(1);
      }).pipe(Effect.provide(layer))
    );
  });
  it("never resends a stale claimed delivery and settles its held capacity once", async () => {
    let calls = 0;
    const layer = layerFor(() => {
      calls++;
      return Effect.succeed({ messageId: "unexpected" });
    });
    await Effect.runPromise(
      Effect.gen(function* () {
        const input = yield* seededInput;
        const dispatch = yield* DmDispatchService;
        const sql = yield* SqlClient.SqlClient;
        const workspace = (yield* sql<{
          workspaceId: string;
        }>`SELECT workspace_id FROM automations WHERE id=${input.automationId}`)[0]!
          .workspaceId;
        const id = crypto.randomUUID();
        const fingerprint = yield* requestFingerprint({
          connectionId: input.connectionId,
          recipientId: input.recipientId,
          message: input.message,
          buttons: input.buttons,
        });
        yield* sql`INSERT INTO quota_reservations(id,workspace_id,billing_owner_user_id,resource,amount,idempotency_key,expires_at,billing_period_start,hold_until_settled)
        VALUES(${id},${workspace},${input.billingOwnerUserId},'dmsSent',1,${crypto.randomUUID()},now()-interval '1 day',date_trunc('month',now()),true)`;
        yield* sql`INSERT INTO automation_dm_dispatches(provider,event_id,automation_id,platform_user_id,step_id,status,request_fingerprint,quota_reservation_id,updated_at)
        VALUES(${input.provider},${input.eventId},${input.automationId},${input.recipientId},${input.stepId},'reserved',${fingerprint},${id},now()-interval '1 hour')`;
        expect((yield* dispatch.sendOnce(input))._tag).toBe("Duplicate");
        expect((yield* dispatch.sendOnce(input))._tag).toBe("Duplicate");
        expect(calls).toBe(0);
        expect(
          (yield* sql<{
            status: string;
            sent: string;
            reserved: string;
          }>`SELECT d.status,s.dms_sent::text AS sent,s.dms_reserved::text AS reserved FROM automation_dm_dispatches d JOIN quota_reservations r ON r.id=d.quota_reservation_id JOIN subscriptions s ON s.billing_account_id=r.billing_account_id WHERE r.id=${id}`)[0]
        ).toEqual({ status: "ambiguous", sent: "1", reserved: "0" });
        expect(
          (yield* dispatch
            .sendOnce({ ...input, message: "changed" })
            .pipe(Effect.flip)).retryable
        ).toBe(false);
      }).pipe(Effect.provide(layer))
    );
  });
  it("counts legacy in-flight deliveries while admitting a new request", async () => {
    let calls = 0;
    const layer = layerFor(() => {
      calls++;
      return Effect.succeed({ messageId: "unexpected" });
    });
    await Effect.runPromise(
      Effect.gen(function* () {
        const input = yield* seededInput;
        const dispatch = yield* DmDispatchService;
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE subscriptions SET dms_sent=1099,dms_sent_period_start=date_trunc('month',now()) WHERE billing_owner_user_id=${input.billingOwnerUserId}`;
        yield* sql`INSERT INTO automation_dm_dispatches(provider,event_id,automation_id,platform_user_id,step_id,status) VALUES(${input.provider},${input.eventId},${input.automationId},${input.recipientId},${input.stepId},'reserved')`;
        expect(
          (yield* dispatch.sendOnce({ ...input, eventId: crypto.randomUUID() }))
            ._tag
        ).toBe("Skipped");
        expect(calls).toBe(0);
      }).pipe(Effect.provide(layer))
    );
  });
  it("retries a confirmed unsent attempt without charging it and binds the request payload", async () => {
    const keys: string[] = [];
    const layer = layerFor((input) => {
      keys.push(input.idempotencyKey);
      return keys.length === 1
        ? Effect.fail(
            new ProviderDmError({
              message: "not sent",
              deliveryState: "not_sent",
              retryable: true,
            })
          )
        : Effect.succeed({ messageId: "confirmed" });
    });
    await Effect.runPromise(
      Effect.gen(function* () {
        const input = yield* seededInput;
        const dispatch = yield* DmDispatchService;
        const sql = yield* SqlClient.SqlClient;
        expect((yield* dispatch.sendOnce(input).pipe(Effect.result))._tag).toBe(
          "Failure"
        );
        expect(
          (yield* dispatch
            .sendOnce({ ...input, message: "different" })
            .pipe(Effect.flip)).retryable
        ).toBe(false);
        expect((yield* dispatch.sendOnce(input))._tag).toBe("Sent");
        expect(keys).toHaveLength(2);
        expect(keys[0]).toBe(keys[1]);
        expect(
          (yield* sql<{
            status: string;
            count: string;
          }>`SELECT r.status,count(*)::text AS count FROM quota_reservations r JOIN workspaces w ON w.id=r.workspace_id WHERE w.billing_owner_user_id=${input.billingOwnerUserId} GROUP BY r.status ORDER BY r.status`).map(
            (r) => [r.status, r.count]
          )
        ).toEqual([
          ["committed", "1"],
          ["released", "1"],
        ]);
      }).pipe(Effect.provide(layer))
    );
  });
});
