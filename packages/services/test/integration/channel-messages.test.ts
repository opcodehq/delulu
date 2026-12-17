import type { TelegramRequestShape } from "@delulu/communication-telegram";
import {
  type AuthContext,
  MediaId,
  MemberId,
  makeId,
  makeTokenCipher,
  TokenCipher,
} from "@delulu/core";
import type { ChannelMessageContent } from "@delulu/core/domain/content";
import { makePostgresTypes } from "@delulu/db/postgres-types";
import { PgClient } from "@effect/sql-pg";
import { Effect, String as EffectString, Fiber, Layer, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { describe, expect, it, vi } from "vitest";
import { AuthorizationService } from "../../src/authorization";
import {
  ChannelMessageService,
  ChannelMessagingConfig,
} from "../../src/channel-messages";
import { TelegramApiError, TelegramBotApi } from "../../src/channel-telegram";
import { DeploymentConfig } from "../../src/deployment";
import { EntitlementPolicy } from "../../src/entitlements";
import { IdentityService } from "../../src/identity";
import { type JobIntent, JobTransport } from "../../src/job-transport";
import { JobService } from "../../src/jobs";
import { MembershipService } from "../../src/membership";
import { QuotaGuard } from "../../src/quota";
import { PooledQuotaReservations } from "../../src/quota-reservations";
import { WorkspaceAccessService } from "../../src/workspace-access";
import { provisionPaidSubscription } from "./paid-subscription";
import { productTestAuthConfig } from "./product-policy";

const PRIVATE_LINK = /^https:\/\/t\.me\/c\/1234567890\/\d+$/;
const BOT_TOKEN = "987654:AAH-integration_secret_token_value";
const Pg = PgClient.layer({
  types: makePostgresTypes(),
  url: Redacted.make(
    process.env.DATABASE_URL ?? "postgres://delulu:delulu@localhost:5432/delulu"
  ),
  transformQueryNames: EffectString.camelToSnake,
  transformResultNames: EffectString.snakeToCamel,
  transformJson: false,
});
const session = (userId: AuthContext["userId"]): AuthContext => ({
  userId,
  credential: "session",
  scopes: "full",
});
const content = (
  text = "**Launch** is live",
  overrides: Partial<typeof ChannelMessageContent.Type> = {}
): typeof ChannelMessageContent.Type => ({
  text,
  format: "markdown",
  media: [],
  ...overrides,
});

type Responder = (
  call: TelegramRequestShape
) => Effect.Effect<unknown, TelegramApiError> | undefined;

const botUser = { id: 987_654, is_bot: true };
let nextMessageId = 100;
const defaultReply = (call: TelegramRequestShape) => {
  const receipt = {
    chat: { id: call.body.chat_id },
    message_thread_id: call.body.message_thread_id,
  };
  switch (call.method) {
    case "getMe":
      return Effect.succeed({
        id: 987_654,
        is_bot: true,
        username: "launch_bot",
      });
    case "getChat":
      return Effect.succeed(
        call.body.chat_id === "@privatechat"
          ? { id: 55, type: "private" }
          : {
              id: -1_001_234_567_890,
              type: "channel",
              username: "launchnews",
              title: "Launch news",
            }
      );
    case "getChatMember":
      return Effect.succeed({
        status: "administrator",
        user: botUser,
        can_post_messages: true,
      });
    case "sendMediaGroup":
      return Effect.succeed([
        { ...receipt, media_group_id: "album", message_id: nextMessageId++ },
        { ...receipt, media_group_id: "album", message_id: nextMessageId++ },
      ]);
    case "editMessageText":
    case "editMessageCaption":
      return Effect.succeed({ ...receipt, message_id: call.body.message_id });
    default:
      return Effect.succeed({ ...receipt, message_id: nextMessageId++ });
  }
};

const harness = (
  respond: Responder = () => undefined,
  mode: "self_hosted" | "hosted" = "self_hosted",
  hostedEnabled = false
) => {
  const deployment = DeploymentConfig.layer({
    mode,
    registrationEnabled: true,
    version: "test",
    communityApiRatePerMinute: 100,
  });
  const policy = EntitlementPolicy.layer.pipe(Layer.provide(deployment));
  const access = WorkspaceAccessService.layer.pipe(
    Layer.provide([MembershipService.layer, AuthorizationService.layer, policy])
  );
  const calls: { token: string; call: TelegramRequestShape }[] = [];
  const prepared: JobIntent[] = [];
  const transport = Layer.succeed(
    JobTransport,
    JobTransport.of({
      prepare: async (intent) => {
        prepared.push(intent);
      },
    })
  );
  const telegram = Layer.succeed(
    TelegramBotApi,
    TelegramBotApi.of({
      request: (token, call) => {
        calls.push({ token, call });
        return respond(call) ?? defaultReply(call);
      },
    })
  );
  const Jobs = JobService.layer.pipe(Layer.provide(transport));
  const Reservations = PooledQuotaReservations.layer.pipe(
    Layer.provide([productTestAuthConfig, Jobs])
  );
  const Quota = QuotaGuard.layer.pipe(
    Layer.provide([policy, productTestAuthConfig, Reservations])
  );
  const Service = ChannelMessageService.layer.pipe(
    Layer.provide([
      access,
      Layer.succeed(ChannelMessagingConfig, { enabled: hostedEnabled }),
      Quota,
      policy,
      telegram,
      Jobs,
      Layer.succeed(
        TokenCipher,
        TokenCipher.of(makeTokenCipher("channel-test-secret"))
      ),
    ])
  );
  const app = Layer.mergeAll(Service, IdentityService.layer).pipe(
    Layer.provideMerge(Pg)
  );
  const sends = () =>
    calls.filter(({ call }) => call.method.startsWith("send"));
  return {
    calls,
    sends,
    prepared,
    run: <A, E>(
      effect: Effect.Effect<
        A,
        E,
        ChannelMessageService | IdentityService | SqlClient.SqlClient
      >
    ) => Effect.runPromise(effect.pipe(Effect.provide(app))),
  };
};

const forumHarness = () =>
  harness((call) =>
    call.method === "getChat" &&
    (call.body.chat_id === "@launchgroup" || call.body.chat_id === -1_005_555)
      ? Effect.succeed({
          id: -1_005_555,
          type: "supergroup",
          title: "Launch group",
          is_forum: true,
          username: "launchgroup",
          permissions: {
            can_send_messages: true,
            can_send_photos: true,
            can_send_videos: true,
          },
        })
      : call.method === "getChatMember" && call.body.chat_id === -1_005_555
        ? Effect.succeed({ status: "member", user: botUser })
        : undefined
  );

const fixture = Effect.gen(function* () {
  const identity = yield* IdentityService;
  const owner = yield* identity.resolve({ sub: crypto.randomUUID() });
  const workspaceId = owner.personalWorkspace!.id;
  const auth = session(owner.user.id);
  const service = yield* ChannelMessageService;
  const connection = yield* service.connectTelegram(auth, workspaceId, {
    botToken: BOT_TOKEN,
  });
  const destination = yield* service.addDestination(
    auth,
    workspaceId,
    connection.id,
    { chatId: "@launchnews" }
  );
  const message = yield* service.create(auth, workspaceId, {
    content: content(),
    idempotencyKey: crypto.randomUUID(),
  });
  return { auth, workspaceId, connection, destination, message, service };
});
const sendCommand = (destinationIds: string[], expectedVersion = 1) => ({
  expectedVersion,
  destinationIds,
  options: { disableLinkPreview: true, silent: true },
  idempotencyKey: crypto.randomUUID(),
});
const addMember = Effect.fn("test.addMember")(function* (
  workspaceId: string,
  role: "approver" | "viewer" | "editor" | "admin"
) {
  const identity = yield* IdentityService;
  const user = yield* identity.resolve({ sub: crypto.randomUUID() });
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO workspace_members(id,workspace_id,user_id,role) VALUES(${makeId(MemberId)},${workspaceId},${user.user.id},${role})`;
  return session(user.user.id);
});

describe("channel message delivery", () => {
  it("stays unavailable on hosted deployments unless explicitly enabled", async () => {
    const h = harness(undefined, "hosted");
    await h.run(
      Effect.gen(function* () {
        const owner = yield* (yield* IdentityService).resolve({
          sub: crypto.randomUUID(),
        });
        yield* provisionPaidSubscription(owner.user.id);
        const auth = session(owner.user.id);
        const service = yield* ChannelMessageService;
        const workspaceId = owner.personalWorkspace!.id;
        expect(yield* service.destinations(auth, workspaceId)).toMatchObject({
          available: false,
          unavailableReason: expect.any(String),
        });
        const denied = yield* service
          .connectTelegram(auth, workspaceId, { botToken: BOT_TOKEN })
          .pipe(Effect.flip);
        expect(denied._tag).toBe("ForbiddenError");
        expect(h.calls).toHaveLength(0);
      })
    );
  });

  it("verifies bot post permission when adding a destination and stores the token encrypted", async () => {
    const h = harness((call) =>
      call.method === "getChatMember" && call.body.chat_id === -100_999
        ? Effect.succeed({
            status: "administrator",
            user: botUser,
            can_post_messages: false,
          })
        : call.method === "getChat" && call.body.chat_id === "@readonly"
          ? Effect.succeed({
              id: -100_999,
              type: "channel",
              title: "Read only",
              username: "readonly",
            })
          : undefined
    );
    await h.run(
      Effect.gen(function* () {
        const f = yield* fixture;
        expect(f.destination).toMatchObject({
          kind: "channel",
          remoteChatId: "-1001234567890",
          title: "Launch news",
        });
        const noPost = yield* f.service
          .addDestination(f.auth, f.workspaceId, f.connection.id, {
            chatId: "@readonly",
          })
          .pipe(Effect.flip);
        expect(noPost._tag).toBe("ValidationError");
        expect(noPost.message).toContain("permission to post");
        const privateChat = yield* f.service
          .addDestination(f.auth, f.workspaceId, f.connection.id, {
            chatId: "@privatechat",
          })
          .pipe(Effect.flip);
        expect(privateChat._tag).toBe("ValidationError");
        const sql = yield* SqlClient.SqlClient;
        const rows = yield* sql<{
          encryptedCredentials: string;
        }>`SELECT encrypted_credentials FROM channel_connections WHERE id = ${f.connection.id}`;
        expect(rows[0]!.encryptedCredentials).not.toContain("secret_token");
        expect(JSON.stringify(f.connection)).not.toContain("secret_token");
      })
    );
  });

  it("denies sending to approvers, viewers and editors while editors may draft", async () => {
    const h = harness();
    await h.run(
      Effect.gen(function* () {
        const f = yield* fixture;
        for (const role of ["approver", "viewer", "editor"] as const) {
          const member = yield* addMember(f.workspaceId, role);
          const denied = yield* f.service
            .send(
              member,
              f.workspaceId,
              f.message.id,
              sendCommand([f.destination.id])
            )
            .pipe(Effect.flip);
          expect(denied._tag).toBe("ForbiddenError");
          if (role === "editor") {
            const draft = yield* f.service.create(member, f.workspaceId, {
              content: content("Editor draft"),
              idempotencyKey: crypto.randomUUID(),
            });
            expect(draft.draftVersion).toBe(1);
          }
        }
        expect(h.sends()).toHaveLength(0);
        expect(
          h.prepared.filter(
            (intent) => intent.job?.payload._tag === "PublishChannelMessage"
          )
        ).toHaveLength(0);
      })
    );
  });

  it("sends the immutable selected revision with Telegram entities and options", async () => {
    const h = harness();
    await h.run(
      Effect.gen(function* () {
        const f = yield* fixture;
        const command = sendCommand([f.destination.id]);
        const sent = yield* f.service.send(
          f.auth,
          f.workspaceId,
          f.message.id,
          command
        );
        const replayed = yield* f.service.send(
          f.auth,
          f.workspaceId,
          f.message.id,
          command
        );
        expect(replayed.data.map((d) => d.id)).toEqual(
          sent.data.map((d) => d.id)
        );
        const reused = yield* f.service
          .send(f.auth, f.workspaceId, f.message.id, {
            ...command,
            options: {},
          })
          .pipe(Effect.flip);
        expect(reused._tag).toBe("ConflictError");
        yield* f.service.save(f.auth, f.workspaceId, f.message.id, {
          expectedVersion: 1,
          content: content("Later draft"),
        });
        yield* f.service.executeDelivery(f.workspaceId, sent.data[0]!.id);
        expect(h.sends()).toHaveLength(1);
        expect(h.sends()[0]!.token).toBe(BOT_TOKEN);
        expect(h.sends()[0]!.call).toEqual({
          method: "sendMessage",
          body: {
            chat_id: -1_001_234_567_890,
            disable_notification: true,
            text: "Launch is live",
            entities: [{ type: "bold", offset: 0, length: 6 }],
            link_preview_options: { is_disabled: true },
          },
        });
        const view = yield* f.service.get(f.auth, f.workspaceId, f.message.id);
        expect(view.deliveries[0]).toMatchObject({
          status: "succeeded",
          revisionNumber: 1,
          remoteUrl: expect.stringMatching(PRIVATE_LINK),
        });
        const again = yield* f.service
          .send(
            f.auth,
            f.workspaceId,
            f.message.id,
            sendCommand([f.destination.id], 2)
          )
          .pipe(Effect.flip);
        expect(again._tag).toBe("ConflictError");
        expect(
          h.prepared.filter(
            (intent) => intent.job?.payload._tag === "PublishChannelMessage"
          )
        ).toHaveLength(1);
      })
    );
  });

  it("recovers all scheduled receipts after the deadline without reviving cancelled deliveries", async () => {
    const h = forumHarness();
    await h.run(
      Effect.gen(function* () {
        const f = yield* fixture;
        const editor = yield* addMember(f.workspaceId, "editor");
        const topic = yield* f.service.addDestination(
          f.auth,
          f.workspaceId,
          f.connection.id,
          { chatId: "@launchgroup", threadId: 7 }
        );
        const due = Date.now() + 3_600_000;
        const input = {
          ...sendCommand([f.destination.id, topic.id]),
          scheduledAt: new Date(due).toISOString(),
        };
        const send = (value: typeof input, auth = f.auth) =>
          f.service.send(auth, f.workspaceId, f.message.id, value);
        const first = yield* send(input);
        expect(first.data).toHaveLength(2);
        const cancelled = yield* f.service.cancel(
          f.auth,
          f.workspaceId,
          f.message.id,
          first.data[0]!.id
        );
        const pending = first.data[1]!;
        const jobs = h.prepared.length;
        yield* Effect.gen(function* () {
          yield* TestClock.setTime(due + 1);
          expect((yield* send(input, editor).pipe(Effect.flip))._tag).toBe(
            "ForbiddenError"
          );
          const replay = yield* send(input);
          expect(replay.data).toEqual([cancelled, pending]);
          expect(
            (yield* send({ ...input, destinationIds: [topic.id] }).pipe(
              Effect.flip
            ))._tag
          ).toBe("ConflictError");
          expect(
            (yield* send({
              ...input,
              idempotencyKey: crypto.randomUUID(),
            }).pipe(Effect.flip))._tag
          ).toBe("ValidationError");
        }).pipe(Effect.provide(TestClock.layer()));
        expect(h.prepared).toHaveLength(jobs);
        expect(h.sends()).toHaveLength(0);
      })
    );
  });

  it("waits for the scheduled time, can cancel before start and never sends a cancelled delivery", async () => {
    const h = harness();
    await h.run(
      Effect.gen(function* () {
        const f = yield* fixture;
        const at = new Date(Date.now() + 60 * 60 * 1000);
        const scheduled = yield* f.service.send(
          f.auth,
          f.workspaceId,
          f.message.id,
          {
            ...sendCommand([f.destination.id]),
            scheduledAt: at.toISOString(),
          }
        );
        expect(
          yield* f.service.executeDelivery(f.workspaceId, scheduled.data[0]!.id)
        ).toBe(at.getTime());
        expect(h.sends()).toHaveLength(0);
        const cancelled = yield* f.service.cancel(
          f.auth,
          f.workspaceId,
          f.message.id,
          scheduled.data[0]!.id
        );
        expect(cancelled.status).toBe("cancelled");
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE channel_message_deliveries SET status = 'cancelled' WHERE id = ${scheduled.data[0]!.id}`;
        expect(
          yield* f.service.executeDelivery(f.workspaceId, scheduled.data[0]!.id)
        ).toBeNull();
        expect(h.sends()).toHaveLength(0);
        const past = yield* f.service
          .send(f.auth, f.workspaceId, f.message.id, {
            ...sendCommand([f.destination.id]),
            scheduledAt: new Date(Date.now() - 1000).toISOString(),
          })
          .pipe(Effect.flip);
        expect(past._tag).toBe("ValidationError");
      })
    );
  });

  it("marks a crash after the provider call unknown and never sends twice", async () => {
    let crash = true;
    const h = harness((call) => {
      if (call.method === "sendMessage" && crash) {
        crash = false;
        // Telegram applied the send, then this process died before recording it.
        return Effect.die(new Error("worker evicted"));
      }
      return undefined;
    });
    await h.run(
      Effect.gen(function* () {
        const f = yield* fixture;
        const sent = yield* f.service.send(
          f.auth,
          f.workspaceId,
          f.message.id,
          sendCommand([f.destination.id])
        );
        const id = sent.data[0]!.id;
        const crashed = yield* f.service
          .executeDelivery(f.workspaceId, id)
          .pipe(Effect.exit);
        expect(crashed._tag).toBe("Failure");
        const sql = yield* SqlClient.SqlClient;
        const running = yield* sql<{
          status: string;
        }>`SELECT status FROM channel_message_deliveries WHERE id = ${id}`;
        expect(running[0]!.status).toBe("running");
        expect(yield* f.service.executeDelivery(f.workspaceId, id)).toBeNull();
        expect(h.sends()).toHaveLength(1);
        const view = yield* f.service.get(f.auth, f.workspaceId, f.message.id);
        expect(view.deliveries[0]!.status).toBe("unknown");
        const retry = yield* f.service
          .retry(f.auth, f.workspaceId, f.message.id, id)
          .pipe(Effect.flip);
        expect(retry._tag).toBe("ConflictError");
        const resend = yield* f.service
          .send(
            f.auth,
            f.workspaceId,
            f.message.id,
            sendCommand([f.destination.id])
          )
          .pipe(Effect.flip);
        expect(resend._tag).toBe("ConflictError");
        expect(yield* f.service.executeDelivery(f.workspaceId, id)).toBeNull();
        expect(h.sends()).toHaveLength(1);
        const resolved = yield* f.service.resolve(
          f.auth,
          f.workspaceId,
          f.message.id,
          id,
          {
            outcome: "sent",
            remoteMessageId: "4242",
          }
        );
        expect(resolved).toMatchObject({
          status: "succeeded",
          remoteMessageIds: ["4242"],
          remoteUrl: "https://t.me/c/1234567890/4242",
        });
      })
    );
  });

  it("treats a timeout as unknown and a stale running claim as unknown", async () => {
    const h = harness((call) =>
      call.method === "sendMessage"
        ? Effect.fail(
            new TelegramApiError({
              status: 0,
              delivery: "unknown",
              reason: "timeout",
            })
          )
        : undefined
    );
    await h.run(
      Effect.gen(function* () {
        const f = yield* fixture;
        const sent = yield* f.service.send(
          f.auth,
          f.workspaceId,
          f.message.id,
          sendCommand([f.destination.id])
        );
        yield* f.service.executeDelivery(f.workspaceId, sent.data[0]!.id);
        const view = yield* f.service.get(f.auth, f.workspaceId, f.message.id);
        expect(view.deliveries[0]).toMatchObject({
          status: "unknown",
          error: expect.stringContaining("did not confirm"),
        });
        const other = yield* f.service.create(f.auth, f.workspaceId, {
          content: content("Other"),
          idempotencyKey: crypto.randomUUID(),
        });
        const stale = yield* f.service.send(
          f.auth,
          f.workspaceId,
          other.id,
          sendCommand([f.destination.id])
        );
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE channel_message_deliveries SET status = 'running', updated_at = now() - interval '5 minutes' WHERE id = ${stale.data[0]!.id}`;
        expect(
          (yield* f.service.get(f.auth, f.workspaceId, other.id)).deliveries[0]!
            .status
        ).toBe("unknown");
      })
    );
  });

  it("allows a retry only after a definite failure and then sends exactly once", async () => {
    let reject = true;
    const h = harness((call) => {
      if (call.method === "sendMessage" && reject) {
        reject = false;
        return Effect.fail(
          new TelegramApiError({
            status: 403,
            delivery: "not_sent",
            reason: "rejected",
            description: "Forbidden: bot is not a member of the channel chat",
          })
        );
      }
      return undefined;
    });
    await h.run(
      Effect.gen(function* () {
        const f = yield* fixture;
        const sent = yield* f.service.send(
          f.auth,
          f.workspaceId,
          f.message.id,
          sendCommand([f.destination.id])
        );
        const id = sent.data[0]!.id;
        yield* f.service.executeDelivery(f.workspaceId, id);
        const failed = (yield* f.service.get(
          f.auth,
          f.workspaceId,
          f.message.id
        )).deliveries[0]!;
        expect(failed).toMatchObject({
          status: "failed",
          error: expect.stringContaining("Nothing was sent"),
        });
        expect(failed.error).not.toContain("secret_token");
        const retried = yield* f.service.retry(
          f.auth,
          f.workspaceId,
          f.message.id,
          id
        );
        expect(retried.status).toBe("queued");
        yield* f.service.executeDelivery(f.workspaceId, id);
        expect(h.sends()).toHaveLength(2);
        expect(
          (yield* f.service.get(f.auth, f.workspaceId, f.message.id))
            .deliveries[0]!.status
        ).toBe("succeeded");
        expect(
          h.prepared.filter(
            (intent) => intent.job?.payload._tag === "PublishChannelMessage"
          )
        ).toHaveLength(2);
      })
    );
  });

  it.each([
    "unknown",
    "succeeded",
  ] as const)("blocks a failed edit retry after a later edit is %s", async (outcome) => {
    let count = 0;
    const h = harness((call) => {
      if (call.method !== "editMessageText") {
        return;
      }
      count++;
      if (count === 1 || (count === 2 && outcome === "unknown")) {
        return Effect.fail(
          new TelegramApiError({
            status: count === 1 ? 403 : 0,
            delivery: count === 1 ? "not_sent" : "unknown",
            reason: count === 1 ? "rejected" : "network",
            description: "Unconfirmed edit",
          })
        );
      }
    });
    await h.run(
      Effect.gen(function* () {
        const { service, auth, workspaceId, message, destination } =
          yield* fixture;
        const args = [auth, workspaceId, message.id] as const;
        const sent = yield* service.send(
          ...args,
          sendCommand([destination.id])
        );
        yield* service.executeDelivery(workspaceId, sent.data[0]!.id);
        const edit = (version: number) =>
          service.edit(...args, {
            expectedVersion: version,
            destinationIds: [destination.id],
            idempotencyKey: crypto.randomUUID(),
          });
        const save = (version: number) =>
          service.save(...args, {
            expectedVersion: version,
            content: content("Version " + (version + 1)),
          });
        yield* save(1);
        const first = (yield* edit(2)).data[0]!;
        yield* service.executeDelivery(workspaceId, first.id);
        yield* save(2);
        const second = (yield* edit(3)).data[0]!;
        yield* service.executeDelivery(workspaceId, second.id);
        const view = yield* service.get(...args);
        expect(view.deliveries.find((d) => d.id === first.id)?.status).toBe(
          "failed"
        );
        expect(view.deliveries.find((d) => d.id === second.id)?.status).toBe(
          outcome
        );
        yield* save(3);
        if (outcome === "unknown") {
          expect((yield* edit(4).pipe(Effect.result))._tag).toBe("Failure");
          expect(
            (yield* service.retry(...args, first.id).pipe(Effect.result))._tag
          ).toBe("Failure");
          yield* service.resolve(...args, second.id, {
            outcome: "sent",
            remoteMessageId: second.remoteMessageIds[0]!,
          });
        }
        const stale = yield* service.retry(...args, first.id).pipe(Effect.flip);
        expect(stale._tag).toBe("ConflictError");
        // A retry queued by a pre-upgrade worker must also stop at execution.
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE channel_message_deliveries SET status='queued' WHERE id=${first.id}`;
        yield* service.executeDelivery(workspaceId, first.id);
        expect(count).toBe(2);
        expect(
          (yield* service.get(...args)).deliveries.find(
            (d) => d.id === first.id
          )
        ).toMatchObject({
          status: "failed",
          error: expect.stringContaining("newer revision"),
        });
        const latest = (yield* edit(4)).data[0]!;
        yield* service.executeDelivery(workspaceId, latest.id);
        expect(count).toBe(3);
        expect(
          (yield* service.get(...args)).deliveries.find(
            (d) => d.id === latest.id
          )?.status
        ).toBe("succeeded");
      })
    );
  });

  it.each([
    "disconnect",
    "retry",
  ])("stops a stale Telegram send after a %s during permission checks", async (scenario) => {
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let wait = false;
    const h = harness((call) => {
      if (wait && call.method === "getChatMember") {
        wait = false;
        return Effect.promise(async () => {
          started.resolve();
          await release.promise;
          return {
            user: botUser,
            status: "administrator",
            can_post_messages: true,
          };
        });
      }
    });
    await h.run(
      Effect.gen(function* () {
        const { service, workspaceId, auth, connection, message, destination } =
          yield* fixture;
        const args = [auth, workspaceId, message.id] as const;
        const id = (yield* service.send(...args, sendCommand([destination.id])))
          .data[0]!.id;
        wait = true;
        const run = service.executeDelivery(workspaceId, id);
        const first = yield* Effect.forkChild(run);
        yield* Effect.promise(() => started.promise);
        if (scenario === "disconnect") {
          yield* service.disconnect(auth, workspaceId, connection.id);
        } else {
          yield* run;
          yield* service.resolve(...args, id, { outcome: "not_sent" });
          yield* service.retry(...args, id);
          yield* run;
        }
        release.resolve();
        yield* Fiber.join(first);
        expect(h.sends()).toHaveLength(scenario === "disconnect" ? 0 : 1);
        expect((yield* service.get(...args)).deliveries[0]!.status).toBe(
          scenario === "disconnect" ? "failed" : "succeeded"
        );
      })
    );
  });

  it("ignores a late receipt when a manually retried attempt already owns the delivery", async () => {
    const firstStarted = Promise.withResolvers<void>();
    const secondStarted = Promise.withResolvers<void>();
    const firstReply = Promise.withResolvers<number>();
    const secondReply = Promise.withResolvers<number>();
    let calls = 0;
    const h = harness((call) => {
      if (call.method !== "sendMessage") {
        return;
      }
      const first = ++calls === 1;
      return Effect.promise(async () => {
        (first ? firstStarted : secondStarted).resolve();
        const id = await (first ? firstReply : secondReply).promise;
        return { message_id: id, chat: { id: call.body.chat_id } };
      });
    });
    await h.run(
      Effect.gen(function* () {
        const { service, auth, workspaceId, message, destination } =
          yield* fixture;
        const args = [auth, workspaceId, message.id] as const;
        const sent = yield* service.send(
          ...args,
          sendCommand([destination.id])
        );
        const id = sent.data[0]!.id;
        const run = service.executeDelivery(workspaceId, id);
        const first = yield* Effect.forkChild(run);
        yield* Effect.promise(() => firstStarted.promise);
        yield* run;
        yield* service.resolve(...args, id, { outcome: "not_sent" });
        yield* service.retry(...args, id);
        const second = yield* Effect.forkChild(run);
        yield* Effect.promise(() => secondStarted.promise);
        firstReply.resolve(701);
        yield* Fiber.join(first);
        const pending = (yield* service.get(...args)).deliveries[0]!;
        secondReply.resolve(702);
        yield* Fiber.join(second);
        expect(pending).toMatchObject({
          status: "running",
          remoteMessageIds: [],
        });
        expect((yield* service.get(...args)).deliveries[0]).toMatchObject({
          status: "succeeded",
          remoteMessageIds: ["702"],
        });
        expect(calls).toBe(2);
      })
    );
  });

  it.each([
    "revoked",
    "wrong chat",
    "wrong bot",
    "wrong credential",
    "removed",
    "unavailable",
    "rate limit",
  ])("checks Telegram access before a queued send (%s)", async (scenario) => {
    let changed = false;
    const h = harness((call) => {
      if (!changed) {
        return;
      }
      if (call.method === "getMe" && scenario === "wrong credential") {
        return Effect.succeed({ id: 123, is_bot: true, username: "other_bot" });
      }
      if (call.method === "getChat" && scenario === "wrong chat") {
        return Effect.succeed({ id: -100_222, type: "channel" });
      }
      if (call.method !== "getChatMember") {
        return;
      }
      if (scenario === "unavailable" || scenario === "rate limit") {
        return Effect.fail(
          new TelegramApiError(
            scenario === "rate limit"
              ? {
                  status: 429,
                  reason: "rate_limited",
                  delivery: "not_sent",
                  retryAfterMs: 3000,
                }
              : { status: 0, reason: "timeout", delivery: "unknown" }
          )
        );
      }
      return Effect.succeed({
        status: scenario === "removed" ? "left" : "administrator",
        user: scenario === "wrong bot" ? { ...botUser, id: 1 } : botUser,
        can_post_messages: scenario !== "revoked",
      });
    });
    await h.run(
      Effect.gen(function* () {
        const f = yield* fixture;
        const sent = yield* f.service.send(
          f.auth,
          f.workspaceId,
          f.message.id,
          sendCommand([f.destination.id])
        );
        const id = sent.data[0]!.id;
        changed = true;
        const next = yield* f.service.executeDelivery(f.workspaceId, id);
        expect(h.sends()).toHaveLength(0);
        const delivery = (yield* f.service.get(
          f.auth,
          f.workspaceId,
          f.message.id
        )).deliveries[0]!;
        expect(delivery).toMatchObject({
          status: scenario === "rate limit" ? "queued" : "failed",
          remoteMessageIds: [],
        });
        expect(delivery.error).not.toContain(BOT_TOKEN);
        if (scenario === "rate limit") {
          expect(next).toBeGreaterThan(Date.now());
          changed = false;
          yield* f.service.executeDelivery(f.workspaceId, id);
          expect(h.sends()).toHaveLength(1);
        }
      })
    );
  });

  it("rechecks Telegram posting permissions before editing a delivered message", async () => {
    let revoked = false;
    const h = harness((call) =>
      revoked && call.method === "getChatMember"
        ? Effect.succeed({ status: "left", user: botUser })
        : undefined
    );
    await h.run(
      Effect.gen(function* () {
        const { service, auth, workspaceId, message, destination } =
          yield* fixture;
        const args = [auth, workspaceId, message.id] as const;
        const sent = yield* service.send(
          ...args,
          sendCommand([destination.id])
        );
        yield* service.executeDelivery(workspaceId, sent.data[0]!.id);
        yield* service.save(...args, {
          expectedVersion: 1,
          content: content("Corrected copy"),
        });
        const edit = (yield* service.edit(...args, {
          expectedVersion: 2,
          destinationIds: [destination.id],
          idempotencyKey: crypto.randomUUID(),
        })).data[0]!;
        revoked = true;
        yield* service.executeDelivery(workspaceId, edit.id);
        expect(
          h.calls.some(({ call }) => call.method === "editMessageText")
        ).toBe(false);
        expect(
          (yield* service.get(...args)).deliveries.find((d) => d.id === edit.id)
            ?.status
        ).toBe("failed");
      })
    );
  });

  it("requeues a definite rate limit without sending twice", async () => {
    let limited = true;
    const h = harness((call) => {
      if (call.method === "sendMessage" && limited) {
        limited = false;
        return Effect.fail(
          new TelegramApiError({
            status: 429,
            delivery: "not_sent",
            reason: "rate_limited",
            retryAfterMs: 3000,
          })
        );
      }
      return undefined;
    });
    await h.run(
      Effect.gen(function* () {
        const f = yield* fixture;
        const sent = yield* f.service.send(
          f.auth,
          f.workspaceId,
          f.message.id,
          sendCommand([f.destination.id])
        );
        const next = yield* f.service.executeDelivery(
          f.workspaceId,
          sent.data[0]!.id
        );
        expect(next).toBeGreaterThan(Date.now());
        expect(
          (yield* f.service.get(f.auth, f.workspaceId, f.message.id))
            .deliveries[0]!.status
        ).toBe("queued");
        yield* f.service.executeDelivery(f.workspaceId, sent.data[0]!.id);
        expect(h.sends()).toHaveLength(2);
        expect(
          (yield* f.service.get(f.auth, f.workspaceId, f.message.id))
            .deliveries[0]!.status
        ).toBe("succeeded");
      })
    );
  });

  it("sends albums to several destinations, validates limits per destination and edits captions explicitly", async () => {
    const h = forumHarness();
    await h.run(
      Effect.gen(function* () {
        const f = yield* fixture;
        const topic = yield* f.service.addDestination(
          f.auth,
          f.workspaceId,
          f.connection.id,
          {
            chatId: "@launchgroup",
            threadId: 7,
          }
        );
        expect(topic).toMatchObject({ kind: "topic", remoteThreadId: "7" });
        const sql = yield* SqlClient.SqlClient;
        const media = [makeId(MediaId), makeId(MediaId)];
        for (const [index, id] of media.entries()) {
          yield* sql`INSERT INTO media (id, workspace_id, bucket_key, url, media_type, mime_type, size_bytes, status) VALUES (${id}, ${f.workspaceId}, ${`k/${id}`}, ${`https://cdn.example.com/${id}`}, ${index === 0 ? "image" : "video"}, ${index === 0 ? "image/jpeg" : "video/mp4"}, 1000, 'ready')`;
        }
        const long = yield* f.service.create(f.auth, f.workspaceId, {
          content: content("x".repeat(1100), { media: [{ id: media[0]! }] }),
          idempotencyKey: crypto.randomUUID(),
        });
        const tooLong = yield* f.service
          .send(f.auth, f.workspaceId, long.id, sendCommand([f.destination.id]))
          .pipe(Effect.flip);
        expect(tooLong._tag).toBe("ValidationError");
        expect(tooLong.message).toContain("1024");
        const album = yield* f.service.create(f.auth, f.workspaceId, {
          content: content("*Album*", { media: media.map((id) => ({ id })) }),
          idempotencyKey: crypto.randomUUID(),
        });
        const sent = yield* f.service.send(
          f.auth,
          f.workspaceId,
          album.id,
          sendCommand([f.destination.id, topic.id])
        );
        expect(sent.data).toHaveLength(2);
        for (const delivery of sent.data) {
          yield* f.service.executeDelivery(f.workspaceId, delivery.id);
        }
        const groupCall = h
          .sends()
          .find(({ call }) => call.body.message_thread_id === 7)!.call;
        expect(groupCall).toMatchObject({
          method: "sendMediaGroup",
          body: {
            chat_id: -1_005_555,
            message_thread_id: 7,
            media: [
              {
                type: "photo",
                media: `https://cdn.example.com/${media[0]}`,
                caption: "Album",
                caption_entities: [{ type: "italic", offset: 0, length: 5 }],
              },
              { type: "video", media: `https://cdn.example.com/${media[1]}` },
            ],
          },
        });
        const sentView = yield* f.service.get(f.auth, f.workspaceId, album.id);
        expect(
          sentView.deliveries.every(
            (d) => d.status === "succeeded" && d.remoteMessageIds.length === 2
          )
        ).toBe(true);
        const unchanged = yield* f.service
          .edit(f.auth, f.workspaceId, album.id, {
            expectedVersion: 1,
            destinationIds: [f.destination.id],
            idempotencyKey: crypto.randomUUID(),
          })
          .pipe(Effect.flip);
        expect(unchanged._tag).toBe("ValidationError");
        const mediaChange = yield* f.service.save(
          f.auth,
          f.workspaceId,
          album.id,
          {
            expectedVersion: 1,
            content: content("Album", { media: [{ id: media[0]! }] }),
          }
        );
        const rejected = yield* f.service
          .edit(f.auth, f.workspaceId, album.id, {
            expectedVersion: mediaChange.draftVersion,
            destinationIds: [f.destination.id],
            idempotencyKey: crypto.randomUUID(),
          })
          .pipe(Effect.flip);
        expect(rejected.message).toContain("text only");
        const captionChange = yield* f.service.save(
          f.auth,
          f.workspaceId,
          album.id,
          {
            expectedVersion: mediaChange.draftVersion,
            content: content("Updated **album**", {
              media: media.map((id) => ({ id })),
            }),
          }
        );
        const edits = yield* f.service.edit(f.auth, f.workspaceId, album.id, {
          expectedVersion: captionChange.draftVersion,
          destinationIds: [f.destination.id],
          idempotencyKey: crypto.randomUUID(),
        });
        yield* f.service.executeDelivery(f.workspaceId, edits.data[0]!.id);
        const editCall = h.calls.find(
          ({ call }) => call.method === "editMessageCaption"
        )!.call;
        const original = sentView.deliveries.find(
          (d) => d.destinationId === f.destination.id
        )!;
        expect(editCall.body).toEqual({
          chat_id: -1_001_234_567_890,
          message_id: Number(original.remoteMessageIds[0]),
          caption: "Updated album",
          caption_entities: [{ type: "bold", offset: 8, length: 5 }],
        });
        const final = yield* f.service.get(f.auth, f.workspaceId, album.id);
        expect(
          final.deliveries.find((d) => d.operation === "edit")
        ).toMatchObject({ status: "succeeded", sendDeliveryId: original.id });
        expect(h.sends()).toHaveLength(2);
      })
    );
  });

  it("charges one monthly post per message, counts destinations as connected accounts and enforces the limit", async () => {
    const h = harness(undefined, "hosted", true);
    await h.run(
      Effect.gen(function* () {
        const owner = yield* (yield* IdentityService).resolve({
          sub: crypto.randomUUID(),
        });
        yield* provisionPaidSubscription(owner.user.id, "ECHO");
        const auth = session(owner.user.id);
        const workspaceId = owner.personalWorkspace!.id;
        const service = yield* ChannelMessageService;
        const sql = yield* SqlClient.SqlClient;
        const usage = () =>
          sql<{
            posts: string;
            connections: string;
          }>`SELECT monthly_posts::text AS posts, social_accounts::text AS connections FROM subscriptions WHERE billing_owner_user_id = ${owner.user.id}`.pipe(
            Effect.map((rows) => rows[0])
          );
        const connection = yield* service.connectTelegram(auth, workspaceId, {
          botToken: BOT_TOKEN,
        });
        expect((yield* usage())!.connections).toBe("0");
        const destination = yield* service.addDestination(
          auth,
          workspaceId,
          connection.id,
          { chatId: "@launchnews" }
        );
        yield* service.addDestination(auth, workspaceId, connection.id, {
          chatId: "@launchnews",
        });
        expect((yield* usage())!.connections).toBe("1");
        yield* sql`UPDATE subscriptions SET monthly_posts = 149 WHERE billing_owner_user_id = ${owner.user.id}`;
        const key = crypto.randomUUID();
        const created = yield* Effect.all(
          Array.from({ length: 4 }, () =>
            service.create(auth, workspaceId, {
              content: content(),
              idempotencyKey: key,
            })
          ),
          { concurrency: "unbounded" }
        );
        expect(new Set(created.map((message) => message.id)).size).toBe(1);
        yield* service.save(auth, workspaceId, created[0]!.id, {
          expectedVersion: 1,
          content: content("Edited"),
        });
        const over = yield* service
          .create(auth, workspaceId, {
            content: content(),
            idempotencyKey: crypto.randomUUID(),
          })
          .pipe(Effect.flip);
        expect(over._tag).toBe("QuotaExceededError");
        expect((yield* usage())!.posts).toBe("150");
        yield* service.removeDestination(auth, workspaceId, destination.id);
        expect((yield* usage())!.connections).toBe("0");
        const gone = yield* service
          .send(
            auth,
            workspaceId,
            created[0]!.id,
            sendCommand([destination.id], 2)
          )
          .pipe(Effect.flip);
        expect(gone._tag).toBe("ValidationError");
      })
    );
  });
});

it.each([
  "normal",
  "disconnect",
  "retry",
  "revocation",
])("checks Discord delivery ownership during webhook verification (%s)", async (scenario) => {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let wait = false;
  const id = "123456789012345678";
  const channel = "234567890123456789";
  const webhookUrl =
    "https://discord.com/api/webhooks/" +
    id +
    "/fixture_token_1234567890123456789012";
  const fetcher = vi.fn(async (url: string) => {
    if (wait && url === webhookUrl) {
      wait = false;
      started.resolve();
      await release.promise;
    }
    return url === webhookUrl
      ? Response.json({
          type: 1,
          id,
          channel_id: channel,
          guild_id: "345678901234567890",
          name: "Launch",
        })
      : Response.json({
          id: "456789012345678901",
          webhook_id: id,
          channel_id: channel,
        });
  });
  vi.stubGlobal("fetch", fetcher);
  try {
    await harness().run(
      Effect.gen(function* () {
        const { auth, service, workspaceId, message } = yield* fixture;
        const connection = yield* service.connectDiscord(auth, workspaceId, {
          webhookUrl,
        });
        expect(connection.provider).toBe("discord");
        const sql = yield* SqlClient.SqlClient;
        const rows = yield* sql<{
          encryptedCredentials: string;
        }>`SELECT encrypted_credentials FROM channel_connections WHERE id=${connection.id}`;
        expect(rows[0]?.encryptedCredentials).not.toContain("fixture_token");
        const mismatch = yield* service
          .addDestination(auth, workspaceId, connection.id, { chatId: "1234" })
          .pipe(Effect.flip);
        expect(mismatch._tag).toBe("ValidationError");
        const destination = yield* service.addDestination(
          auth,
          workspaceId,
          connection.id,
          { chatId: channel }
        );
        expect(destination.provider).toBe("discord");
        const sender =
          scenario === "revocation"
            ? yield* addMember(workspaceId, "admin")
            : auth;
        const sent = yield* service.send(
          sender,
          workspaceId,
          message.id,
          sendCommand([destination.id])
        );
        const delivery = sent.data[0]!;
        const args = [auth, workspaceId, message.id] as const;
        const run = service.executeDelivery(workspaceId, delivery.id);
        wait = true;
        const first = yield* Effect.forkChild(run);
        yield* Effect.promise(() => started.promise);
        if (scenario === "disconnect") {
          yield* service.disconnect(auth, workspaceId, connection.id);
        } else if (scenario === "retry") {
          yield* run;
          yield* service.resolve(...args, delivery.id, { outcome: "not_sent" });
          yield* service.retry(...args, delivery.id);
          yield* run;
        } else if (scenario === "revocation") {
          yield* sql`DELETE FROM workspace_members WHERE workspace_id=${workspaceId} AND user_id=${sender.userId}`;
        }
        release.resolve();
        yield* Fiber.join(first);
        yield* run;
        const latest = yield* service.get(...args);
        const published = scenario === "normal" || scenario === "retry";
        expect(latest.deliveries[0]).toMatchObject({
          status: published ? "succeeded" : "failed",
          remoteMessageIds: published ? ["456789012345678901"] : [],
        });
        expect(
          fetcher.mock.calls.filter(([url]) => url.endsWith("?wait=true"))
        ).toHaveLength(published ? 1 : 0);
      })
    );
  } finally {
    vi.unstubAllGlobals();
  }
});

const mockSlack = (membership: () => Promise<boolean>) => {
  const identity = { team_id: "T123", bot_id: "B123" };
  const channel = "C1234567890";

  const ts = "1777777777.000007";
  const fetcher = vi.fn(async (url: string) => {
    if (url.endsWith("/auth.test")) {
      return Response.json({
        ok: true,
        ...identity,
        team: "Release",
      });
    }
    if (url.includes("/conversations.info?")) {
      const member = await membership();
      return Response.json({
        ok: true,
        channel: {
          id: channel,
          is_member: member,
          is_archived: false,
          is_channel: true,
          name: "news",
        },
      });
    }
    if (url.endsWith("/chat.postMessage")) {
      return Response.json({ ok: true, ts, channel });
    }
    throw new Error("Unexpected Slack request");
  });
  vi.stubGlobal("fetch", fetcher);
  return { fetcher, channel, ts, identity };
};
const slackFixture = Effect.fn("test.slackFixture")(function* (
  channel: string
) {
  const { auth, service, workspaceId, message } = yield* fixture;
  const connection = yield* service.connectSlack(auth, workspaceId, {
    botToken: "xoxb-channel-test-credential",
  });
  const destination = yield* service.addDestination(
    auth,
    workspaceId,
    connection.id,
    { chatId: channel }
  );
  return { auth, service, workspaceId, message, connection, destination };
});

it("requires a fresh destination check when installation credentials rotate during lookup", async () => {
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const { channel } = mockSlack(async () => {
    started.resolve();
    await resume.promise;
    return true;
  });
  try {
    await harness().run(
      Effect.gen(function* () {
        const { service, auth, workspaceId } = yield* fixture;
        const connect = (suffix: string) =>
          service.connectSlack(auth, workspaceId, {
            botToken: "xoxb-test-credential-" + suffix,
          });
        const connection = yield* connect("first");
        const select = () =>
          service.addDestination(auth, workspaceId, connection.id, {
            chatId: channel,
          });
        const attempt = yield* Effect.forkChild(select().pipe(Effect.result));
        yield* Effect.promise(() => started.promise);
        const rotated = yield* connect("second");
        resume.resolve();
        expect(rotated.id).toBe(connection.id);
        expect(yield* Fiber.join(attempt)).toMatchObject({
          _tag: "Failure",
          failure: {
            _tag: "ValidationError",
            message: expect.stringContaining("credentials changed"),
          },
        });
        expect(
          (yield* service.destinations(auth, workspaceId)).destinations.some(
            (d) => d.remoteChatId === channel
          )
        ).toBe(false);
        expect((yield* select()).remoteChatId).toBe(channel);
      })
    );
  } finally {
    resume.resolve();
    vi.unstubAllGlobals();
  }
});

it.each([
  "bot_id",
  "team_id",
] as const)("prevents a Slack send after %s changes, then allows a verified retry", async (field) => {
  const { identity, channel, fetcher, ts } = mockSlack(async () => true);
  try {
    await harness().run(
      Effect.gen(function* () {
        const { service, auth, workspaceId, message, destination } =
          yield* slackFixture(channel);
        const scheduled = yield* service.send(auth, workspaceId, message.id, {
          ...sendCommand([destination.id]),
          options: {},
        });
        const id = scheduled.data[0]!.id;
        const saved = identity[field];
        identity[field] = saved + "9";
        yield* service.executeDelivery(workspaceId, id);
        expect(
          (yield* service.get(auth, workspaceId, message.id)).deliveries[0]
        ).toMatchObject({ status: "failed", remoteMessageIds: [] });
        expect(
          fetcher.mock.calls.filter(([url]) =>
            url.endsWith("/chat.postMessage")
          )
        ).toHaveLength(0);
        identity[field] = saved;
        yield* service.retry(auth, workspaceId, message.id, id);
        yield* service.executeDelivery(workspaceId, id);
        expect(
          (yield* service.get(auth, workspaceId, message.id)).deliveries[0]
        ).toMatchObject({ status: "succeeded", remoteMessageIds: [ts] });
        expect(
          fetcher.mock.calls.filter(([url]) =>
            url.endsWith("/chat.postMessage")
          )
        ).toHaveLength(1);
      })
    );
  } finally {
    vi.unstubAllGlobals();
  }
});

it("requires a confirmed top-level Slack text message for a reply", async () => {
  const { channel, fetcher } = mockSlack(async () => true);
  try {
    await harness().run(
      Effect.gen(function* () {
        const { auth, service, workspaceId, message, destination } =
          yield* slackFixture(channel);
        const send = (id: string) =>
          service.send(auth, workspaceId, id, {
            ...sendCommand([destination.id]),
            options: { disableLinkPreview: true },
          });
        const reply = (replyToMessageId: string) =>
          service.create(auth, workspaceId, {
            content: content("Reply", { replyToMessageId }),
            idempotencyKey: crypto.randomUUID(),
          });
        const root = yield* send(message.id);
        const child = yield* reply(message.id);
        const queued = yield* send(child.id).pipe(Effect.flip);
        expect(queued._tag).toBe("ValidationError");
        yield* service.executeDelivery(workspaceId, root.data[0]!.id);
        const sent = yield* send(child.id);
        yield* service.executeDelivery(workspaceId, sent.data[0]!.id);
        const sql = yield* SqlClient.SqlClient;
        const mediaId = makeId(MediaId);
        yield* sql`INSERT INTO media (id, workspace_id, bucket_key, url, media_type, mime_type, size_bytes, status) VALUES (${mediaId}, ${workspaceId}, ${mediaId}, 'https://cdn.example.com/image.jpg', 'image', 'image/jpeg', 1000, 'ready')`;
        const file = yield* service.create(auth, workspaceId, {
          content: content("File", { media: [{ id: mediaId }] }),
          idempotencyKey: crypto.randomUUID(),
        });
        const fileSend = yield* send(file.id);
        // A manually confirmed file share can carry a timestamp.
        yield* sql`UPDATE channel_message_deliveries SET status='succeeded',remote_message_ids=ARRAY['1777777777.000008'] WHERE id=${fileSend.data[0]!.id}`;
        const fileReply = yield* reply(file.id);
        expect((yield* send(fileReply.id).pipe(Effect.flip))._tag).toBe(
          "ValidationError"
        );
        // A previous worker version allowed this reply into the queue.
        const pending = crypto.randomUUID();
        yield* sql`INSERT INTO channel_message_deliveries
          (id,workspace_id,message_id,destination_id,revision_id,operation,options,idempotency_key,request_fingerprint,scheduled_at,created_by_user_id)
          SELECT ${pending},workspace_id,id,${destination.id},draft_revision_id,'send','{}',${pending},'legacy',now(),created_by_user_id
          FROM channel_messages WHERE id=${fileReply.id}`;
        yield* service.executeDelivery(workspaceId, pending);
        expect(
          (yield* service.get(auth, workspaceId, fileReply.id)).deliveries[0]
        ).toMatchObject({
          status: "failed",
          error: expect.stringContaining("top-level Slack"),
        });
        const nested = yield* reply(child.id);
        expect((yield* send(nested.id).pipe(Effect.flip))._tag).toBe(
          "ValidationError"
        );
        expect(
          fetcher.mock.calls.filter(([url]) =>
            url.endsWith("/chat.postMessage")
          )
        ).toHaveLength(2);
      })
    );
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each([
  false,
  true,
])("checks Slack membership and connection during retry (disconnected=%s)", async (disconnect) => {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let pause = false;
  let member = true;
  const { channel, ts, fetcher } = mockSlack(async () => {
    if (pause) {
      started.resolve();
      await release.promise;
    }
    return member;
  });
  try {
    await harness().run(
      Effect.gen(function* () {
        const { auth, service, workspaceId, message, connection, destination } =
          yield* slackFixture(channel);
        expect(destination).toMatchObject({
          provider: "slack",
          remoteChatId: channel,
          title: "#news",
        });
        const command = sendCommand([destination.id]);
        const silent = yield* service
          .send(auth, workspaceId, message.id, command)
          .pipe(Effect.flip);
        expect(silent._tag).toBe("ValidationError");
        const scheduled = yield* service.send(auth, workspaceId, message.id, {
          ...command,
          options: { disableLinkPreview: true },
        });
        const id = scheduled.data[0]!.id;
        member = false;
        yield* service.executeDelivery(workspaceId, id);
        expect(
          (yield* service.get(auth, workspaceId, message.id)).deliveries[0]
            ?.status
        ).toBe("failed");
        member = true;
        yield* service.retry(auth, workspaceId, message.id, id);
        pause = true;
        const retry = yield* Effect.forkChild(
          service.executeDelivery(workspaceId, id)
        );
        yield* Effect.promise(() => started.promise);
        if (disconnect) {
          yield* service.disconnect(auth, workspaceId, connection.id);
        }
        release.resolve();
        yield* Fiber.join(retry);
        expect(
          (yield* service.get(auth, workspaceId, message.id)).deliveries[0]
        ).toMatchObject({
          status: disconnect ? "failed" : "succeeded",
          remoteMessageIds: disconnect ? [] : [ts],
        });
        expect(
          fetcher.mock.calls.filter(([url]) =>
            url.endsWith("/chat.postMessage")
          )
        ).toHaveLength(disconnect ? 0 : 1);
      })
    );
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each([
  false,
  true,
])("checks the requesting administrator at retry execution (revoked=%s)", async (revoked) => {
  const h = harness();
  await h.run(
    Effect.gen(function* () {
      const f = yield* fixture;
      const admin = yield* addMember(f.workspaceId, "admin");
      const sender = revoked ? f.auth : admin;
      const retrying = revoked ? admin : f.auth;
      const sent = yield* f.service.send(
        sender,
        f.workspaceId,
        f.message.id,
        sendCommand([f.destination.id])
      );
      const id = sent.data[0]!.id;
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE channel_message_deliveries SET status='failed',attempts=1 WHERE id=${id}`;
      const revoke = () =>
        sql`DELETE FROM workspace_members WHERE workspace_id=${f.workspaceId} AND user_id=${admin.userId}`;
      if (!revoked) {
        yield* revoke();
      }
      yield* f.service.retry(retrying, f.workspaceId, f.message.id, id);
      if (revoked) {
        yield* revoke();
      }
      yield* f.service.executeDelivery(f.workspaceId, id);
      expect(h.sends()).toHaveLength(revoked ? 0 : 1);
      expect(
        (yield* f.service.get(f.auth, f.workspaceId, f.message.id))
          .deliveries[0]?.status
      ).toBe(revoked ? "failed" : "succeeded");
    })
  );
});
it("returns only the unknown delivery's selected content after the draft changes", async () => {
  const h = harness();
  await h.run(
    Effect.gen(function* () {
      const f = yield* fixture;
      const sent = yield* f.service.send(
        f.auth,
        f.workspaceId,
        f.message.id,
        sendCommand([f.destination.id])
      );
      yield* f.service.save(f.auth, f.workspaceId, f.message.id, {
        expectedVersion: 1,
        content: { ...content(), text: "Different draft" },
      });
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE channel_message_deliveries SET status='unknown' WHERE id=${sent.data[0]!.id}`;
      const message = yield* f.service.get(f.auth, f.workspaceId, f.message.id);
      expect(message.content.text).toBe("Different draft");
      expect(message.deliveries[0]).toMatchObject({
        revisionNumber: 1,
        selectedContent: content(),
      });
    })
  );
});

it("pages past 100 messages with tied timestamps and a moved boundary, isolated by workspace", async () => {
  const h = harness();
  await h.run(
    Effect.gen(function* () {
      const f = yield* fixture;
      const sql = yield* SqlClient.SqlClient;
      yield* sql`WITH created AS (
 INSERT INTO channel_messages(id,workspace_id,draft_revision_id,draft_version,creation_key,created_by_user_id,updated_at)
 SELECT gen_random_uuid()::text,${f.workspaceId},gen_random_uuid()::text,1,n::text,${f.auth.userId},'2024-05-10T00:00:00.123456Z' FROM generate_series(1,101) n
 RETURNING *)
 INSERT INTO channel_message_revisions(id,message_id,revision_number,content,created_by_user_id)
 SELECT draft_revision_id,id,1,${JSON.stringify(content())}::jsonb,created_by_user_id FROM created`;
      const first = yield* f.service.list(f.auth, f.workspaceId);
      expect(first.data).toHaveLength(100);
      expect(first.nextCursor).toBeTruthy();
      yield* sql`UPDATE channel_messages SET updated_at=now() WHERE id=${first.data[99]!.id}`;
      const second = yield* f.service.list(
        f.auth,
        f.workspaceId,
        first.nextCursor!
      );
      expect(second.data).toHaveLength(2);
      expect(second.nextCursor).toBeNull();
      expect(
        new Set([...first.data, ...second.data].map((row) => row.id)).size
      ).toBe(102);
      const other = yield* fixture;
      expect(
        (yield* f.service
          .list(other.auth, other.workspaceId, first.nextCursor!)
          .pipe(Effect.flip))._tag
      ).toBe("ValidationError");
    })
  );
});
