import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { describe, expect, it } from "vitest";
import { CancellationService } from "../../src/cancellation";
import { CANCELLATION_CONFIRMATION } from "../../src/cancellation-policy";
import { MessagingService } from "../../src/messaging";
import {
  accountFixture,
  cancellationApp,
  session,
} from "./account-cancellation-fixtures";

describe("recorded account communication audiences", () => {
  it("sends customers only their workspace impact and rechecks membership before delivery", async () => {
    const sent: string[] = [];
    const { App } = cancellationApp({
      send: (input) =>
        Effect.sync(() => {
          sent.push(input.to);
          return {};
        }),
    });
    await Effect.runPromise(
      Effect.gen(function* () {
        const data = yield* accountFixture();
        const cancellation = yield* CancellationService;
        const messaging = yield* MessagingService;
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE brands SET published = true, display_name = 'North Studio', support_email = 'help@north.example', logo_url = 'https://north.example/logo.png' WHERE agency_id = ${data.agencyA.id}`;
        const request = yield* cancellation.startAccount({
          billingAccountId: data.accountA,
          auth: session(data.owner.user.id),
          reason: "unused",
        });
        yield* cancellation.scheduleAccount({
          billingAccountId: data.accountA,
          auth: session(data.owner.user.id),
          requestId: request.id!,
          confirmation: CANCELLATION_CONFIRMATION,
        });
        const messages = yield* sql<{
          id: string;
          userId: string;
          payload: {
            text: string;
            html: string;
            senderName: string;
            replyTo: string;
          };
        }>`SELECT id, user_id, payload FROM message_deliveries WHERE metadata->>'cancellationRequestId' = ${request.id}`;
        const clientA = messages.find(
          (row) => row.userId === data.clientA.user.id
        )!;
        const clientB = messages.find(
          (row) => row.userId === data.clientB.user.id
        )!;
        const financial = messages.find(
          (row) => row.userId === data.owner.user.id
        )!;
        expect(clientA.payload.senderName).toBe("North Studio");
        expect(clientA.payload.replyTo).toBe("help@north.example");
        expect(clientA.payload.html).toContain(
          "https://north.example/logo.png"
        );
        expect(clientA.payload.text).toContain("North Customer One");
        expect(clientA.payload.text).not.toContain("North Customer Two");
        expect(clientA.payload.text).not.toContain("South Customer");
        expect(clientA.payload.text).not.toContain("Reason:");
        expect(clientA.payload.text).not.toContain("/billing");
        expect(clientB.payload.text).toContain("North Customer Two");
        expect(clientB.payload.text).not.toContain("North Customer One");
        expect(financial.payload.text).toContain("North Customer One");
        expect(financial.payload.text).toContain("North Customer Two");
        expect(financial.payload.text).not.toContain("South Customer");
        yield* sql`DELETE FROM workspace_members WHERE workspace_id = ${data.workspaceA} AND user_id = ${data.clientA.user.id}`;
        for (const message of messages) {
          yield* messaging.deliver(message.id);
        }
        const suppressed = yield* sql<{
          status: string;
          suppressionReason: string;
        }>`SELECT status, suppression_reason FROM message_deliveries WHERE id = ${clientA.id}`;
        expect(suppressed[0]).toEqual({
          status: "suppressed",
          suppressionReason: "recipient_no_longer_authorized",
        });
        expect(sent).not.toContain(data.clientA.user.email!);
        expect(sent).toEqual(
          expect.arrayContaining([
            data.owner.user.email!,
            data.clientB.user.email!,
          ])
        );
      }).pipe(Effect.provide(App))
    );
  });

  it("does not let a personal cancellation suppress another agency account's lifecycle event", async () => {
    const { App } = cancellationApp();
    await Effect.runPromise(
      Effect.gen(function* () {
        const data = yield* accountFixture();
        const cancellation = yield* CancellationService;
        const messaging = yield* MessagingService;
        const sql = yield* SqlClient.SqlClient;
        const request = yield* cancellation.start({
          billingOwnerUserId: data.owner.user.id,
          reason: "unused",
        });
        yield* sql`UPDATE cancellation_requests SET status = 'scheduled' WHERE id = ${request.id}`;
        const base = {
          userId: data.owner.user.id,
          email: data.owner.user.email!,
          event: "weekly_usage_digest",
        };
        const agencyKey = `agency-event-${crypto.randomUUID()}`;
        const personalKey = `personal-event-${crypto.randomUUID()}`;
        yield* messaging.track({
          ...base,
          billingAccountId: data.accountB,
          idempotencyKey: agencyKey,
        });
        yield* messaging.track({ ...base, idempotencyKey: personalKey });
        expect(
          (yield* sql`SELECT id FROM message_deliveries WHERE idempotency_key = ${agencyKey}`)
            .length
        ).toBe(1);
        expect(
          (yield* sql`SELECT id FROM message_deliveries WHERE idempotency_key = ${personalKey}`)
            .length
        ).toBe(0);
      }).pipe(Effect.provide(App))
    );
  });

  it("suppresses a retry when financial authority is revoked after its first delivery failure", async () => {
    let calls = 0;
    const { App } = cancellationApp({
      send: () => {
        calls++;
        return Effect.fail("email provider unavailable");
      },
    });
    await Effect.runPromise(
      Effect.gen(function* () {
        const data = yield* accountFixture();
        const messaging = yield* MessagingService;
        const sql = yield* SqlClient.SqlClient;
        const key = `finance-${crypto.randomUUID()}`;
        yield* messaging.sendTransactional({
          userId: data.owner.user.id,
          email: data.owner.user.email!,
          messageType: "account_notice",
          subject: "Account notice",
          html: "North only",
          text: "North only",
          idempotencyKey: key,
          audience: {
            kind: "billing_account",
            billingAccountId: data.accountA,
          },
        });
        const messages = yield* sql<{
          id: string;
        }>`SELECT id FROM message_deliveries WHERE idempotency_key = ${key}`;
        expect(
          (yield* messaging.deliver(messages[0]!.id).pipe(Effect.exit))._tag
        ).toBe("Failure");
        yield* sql`DELETE FROM billing_account_members WHERE billing_account_id = ${data.accountA} AND user_id = ${data.owner.user.id}`;
        yield* messaging.deliver(messages[0]!.id);
        const rows = yield* sql<{
          status: string;
          attempts: number;
        }>`SELECT status, attempts FROM message_deliveries WHERE id = ${messages[0]!.id}`;
        expect(rows[0]).toEqual({ status: "suppressed", attempts: 1 });
        expect(calls).toBe(1);
      }).pipe(Effect.provide(App))
    );
  });

  it("retains a lost non-idempotent send as an unknown business outcome without a blind resend", async () => {
    let calls = 0;
    const { App } = cancellationApp({
      supportsIdempotency: false,
      send: () => {
        calls++;
        return Effect.fail("send response lost");
      },
    });
    await Effect.runPromise(
      Effect.gen(function* () {
        const data = yield* accountFixture();
        const messaging = yield* MessagingService;
        const sql = yield* SqlClient.SqlClient;
        const key = `unknown-${crypto.randomUUID()}`;
        yield* messaging.sendTransactional({
          userId: data.owner.user.id,
          email: data.owner.user.email!,
          messageType: "account_notice",
          subject: "Account notice",
          html: "North only",
          text: "North only",
          idempotencyKey: key,
          audience: {
            kind: "billing_account",
            billingAccountId: data.accountA,
          },
        });
        const id = (yield* sql<{
          id: string;
        }>`SELECT id FROM message_deliveries WHERE idempotency_key = ${key}`)[0]!
          .id;
        yield* messaging.deliver(id);
        yield* messaging.deliver(id);
        const rows = yield* sql<{
          status: string;
          deliveryOutcome: string;
          attempts: number;
        }>`SELECT status, delivery_outcome, attempts FROM message_deliveries WHERE id = ${id}`;
        expect(rows[0]).toEqual({
          status: "failed",
          deliveryOutcome: "unknown",
          attempts: 1,
        });
        expect(calls).toBe(1);
      }).pipe(Effect.provide(App))
    );
  });
});
