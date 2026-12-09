import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { expect, it } from "vitest";
import { CancellationService } from "../../src/cancellation";
import { LifecycleService } from "../../src/lifecycle";
import { MessagingService } from "../../src/messaging";
import {
  accountFixture,
  cancellationApp,
  session,
} from "./account-cancellation-fixtures";

it("derives activity from the workspace account, throttles updates and addresses only its financial audience", async () => {
  const { App, intents } = cancellationApp();
  await Effect.runPromise(
    Effect.gen(function* () {
      const data = yield* accountFixture();
      const lifecycle = yield* LifecycleService;
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE billing_accounts SET last_active_at = now() - interval '10 days' WHERE id IN (${data.accountA}, ${data.accountB}, ${data.personalAccount})`;
      yield* lifecycle.syncWorkspace({
        workspaceId: data.workspaceA,
        idempotencyKey: "north-mutation",
      });
      const first = (yield* sql<{
        lastActiveAt: Date;
      }>`SELECT last_active_at FROM billing_accounts WHERE id = ${data.accountA}`)[0]!
        .lastActiveAt;
      yield* lifecycle.syncWorkspace({
        workspaceId: data.workspaceA,
        idempotencyKey: "north-second",
      });
      expect(
        (yield* sql<{
          lastActiveAt: Date;
        }>`SELECT last_active_at FROM billing_accounts WHERE id = ${data.accountA}`)[0]!
          .lastActiveAt
      ).toEqual(first);
      const others = yield* sql<{
        stale: boolean;
      }>`SELECT last_active_at < now() - interval '9 days' AS stale FROM billing_accounts WHERE id IN (${data.accountB}, ${data.personalAccount})`;
      expect(others.every((row) => row.stale)).toBe(true);
      const messages = yield* sql<{
        userId: string;
        payload: { properties: { billingAccountId: string } };
      }>`SELECT user_id, payload FROM message_deliveries WHERE idempotency_key LIKE ${`north-mutation:${data.accountA}:%`}`;
      expect(messages).toHaveLength(1);
      expect(messages[0]!.userId).toBe(data.owner.user.id);
      expect(messages[0]!.payload.properties.billingAccountId).toBe(
        data.accountA
      );
      expect(
        intents.some(
          (job) =>
            job.payload._tag === "AccountLifecycleDeadline" &&
            job.payload.billingAccountId === data.accountA
        )
      ).toBe(true);
      expect(
        intents.some(
          (job) =>
            job.payload._tag === "ReconcileBillingAccount" &&
            job.payload.billingAccountId === data.accountA
        )
      ).toBe(true);
    }).pipe(Effect.provide(App))
  );
});

it("rechecks cancellation at delivery and ignores deleted history after a new subscription generation", async () => {
  let sent = 0;
  const { App } = cancellationApp({
    track: () =>
      Effect.sync(() => {
        sent++;
      }),
  });
  await Effect.runPromise(
    Effect.gen(function* () {
      const data = yield* accountFixture();
      const lifecycle = yield* LifecycleService;
      const cancellation = yield* CancellationService;
      const messaging = yield* MessagingService;
      const sql = yield* SqlClient.SqlClient;
      const key = `before-cancel-${crypto.randomUUID()}`;
      yield* lifecycle.recordAccount({
        billingAccountId: data.accountA,
        event: "weekly_usage_digest",
        idempotencyKey: key,
        touchActivity: false,
      });
      const request = yield* cancellation.startAccount({
        billingAccountId: data.accountA,
        auth: session(data.owner.user.id),
        reason: "unused",
      });
      yield* sql`UPDATE cancellation_requests SET status = 'scheduled' WHERE id = ${request.id}`;
      const queued = yield* sql<{
        id: string;
      }>`SELECT id FROM message_deliveries WHERE idempotency_key = ${`${key}:${data.accountA}:${data.owner.user.id}`}`;
      yield* messaging.deliver(queued[0]!.id);
      expect(sent).toBe(0);
      expect(
        (yield* sql<{
          status: string;
        }>`SELECT status FROM message_deliveries WHERE id = ${queued[0]!.id}`)[0]!
          .status
      ).toBe("suppressed");
      expect(yield* lifecycle.runAccountScheduled(data.accountA)).toBeNull();
      yield* sql`UPDATE cancellation_requests SET status = 'deleted' WHERE id = ${request.id}`;
      yield* sql`UPDATE subscriptions SET provider_subscription_id = ${`new-${crypto.randomUUID()}`} WHERE billing_account_id = ${data.accountA}`;
      expect(
        yield* lifecycle.runAccountScheduled(data.accountA)
      ).toBeGreaterThan(Date.now());
      const active = yield* sql<{
        id: string;
      }>`SELECT id FROM message_deliveries WHERE metadata->'audience'->>'billingAccountId' = ${data.accountA} AND message_type = 'weekly_usage_digest' AND status = 'queued'`;
      // The account can produce a fresh digest after purchase; deleted history does not suppress it.
      expect(active.length).toBeGreaterThan(0);
    }).pipe(Effect.provide(App))
  );
});
