import {
  CompletionId,
  CompletionType,
  ConflictError,
  DeliveryAttemptId,
  DeliveryCursor,
  NotFoundError,
  ProviderUnavailableError,
} from "@delulu/contracts";
import { AnalyticsCompletion, PostCompletion } from "@delulu/core";
import { Effect, Redacted, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { readBoundedJson } from "./bounded-json";
import { sha256Hex } from "./crypto";
import {
  WorkspaceWebhookConfig,
  workspaceWebhookUrl,
} from "./workspace-webhooks";

interface Subscription {
  workspaceId: string;
  eventType: CompletionType;
}
type Event = Subscription & { eventId: string };
const missing = () =>
  new NotFoundError({
    resource: "webhook",
    message: "Webhook delivery not found",
  });
const unavailable = () =>
  new ProviderUnavailableError({
    message: "The delivery service could not confirm the request",
    provider: "svix",
    retryable: true,
  });
const conflict = () =>
  new ConflictError({
    resource: "webhook",
    message:
      "Only a failed attempt at the original active endpoint can be replayed",
  });
const timestamp = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d\d-\d\dT[0-9:.]+(?:Z|[+-]\d\d:\d\d)$/)
);
const messageId = Schema.String.check(
  Schema.isPattern(/^msg_[a-zA-Z0-9_-]{1,180}$/)
);
const endpointId = Schema.String.check(
  Schema.isPattern(/^ep_[a-zA-Z0-9_-]{1,180}$/)
);
const message = Schema.Struct({
  id: messageId,
  eventType: CompletionType,
  eventId: CompletionId,
  timestamp,
});
const attempt = Schema.Struct({
  id: DeliveryAttemptId,
  msgId: messageId,
  endpointId,
  timestamp,
  status: Schema.Literals([0, 1, 2, 3]),
  triggerType: Schema.Literals([0, 1]),
  responseStatusCode: Schema.Int,
  responseDurationMs: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
const pagination = {
  done: Schema.Boolean,
  iterator: Schema.NullOr(DeliveryCursor),
};
const messages = Schema.Struct({
  ...pagination,
  data: Schema.Array(message).check(Schema.isMaxLength(25)),
});
const attempts = Schema.Struct({
  ...pagination,
  data: Schema.Array(attempt).check(Schema.isMaxLength(25)),
});
const delivery = Schema.Struct({ ...attempt.fields, url: Schema.String });
const endpoint = Schema.Struct({
  id: endpointId,
  url: Schema.String,
  disabled: Schema.optional(Schema.Boolean),
  channels: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
  filterTypes: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
});
const envelope = {
  id: CompletionId,
  workspaceId: Schema.String,
  version: Schema.Literal(1),
  occurredAt: timestamp,
};
const post = PostCompletion.fields;
const analytics = AnalyticsCompletion.fields;
const completion = Schema.Union([
  Schema.Struct({
    ...envelope,
    type: Schema.Literal("post.completed"),
    data: Schema.Struct({
      postId: post.postId,
      revisionId: post.revisionId,
      status: post.status,
      published: post.published,
      failed: post.failed,
    }),
  }),
  Schema.Struct({
    ...envelope,
    type: Schema.Literal("analytics.completed"),
    data: Schema.Struct({
      connectionId: analytics.connectionId,
      windowDays: analytics.windowDays,
      since: analytics.since,
      until: analytics.until,
    }),
  }),
]);
const messageWithPayload = Schema.Struct({
  ...message.fields,
  payload: Schema.Unknown,
});

// Resolve routing only from the server's enrollment and application UID.
// The caller cannot choose a destination or supply a new message body.
const application = Effect.fnUntraced(function* ({
  workspaceId,
  eventType,
}: Subscription) {
  const config = yield* WorkspaceWebhookConfig;
  const enabled =
    eventType === "post.completed"
      ? config.workspaceIds
      : config.analyticsWorkspaceIds;
  if (!enabled?.has(workspaceId)) {
    return yield* missing();
  }
  if (!config.token) {
    return yield* unavailable();
  }
  const token = Redacted.value(config.token);
  const base = yield* Effect.try({
    try: () => workspaceWebhookUrl(token, workspaceId),
    catch: unavailable,
  });
  const deadline = AbortSignal.timeout(12_000);
  const request = (path: string, key?: string) =>
    Effect.tryPromise({
      try: async (signal) => {
        const response = await fetch(base + path, {
          method: key ? "POST" : "GET",
          redirect: "manual",
          signal: AbortSignal.any([signal, deadline]),
          headers: {
            authorization: "Bearer " + token,
            ...(key ? { "idempotency-key": key } : {}),
          },
        });
        if (!response.ok || key) {
          await response.body?.cancel();
        }
        if (response.status === 404) {
          throw missing();
        }
        if (!response.ok) {
          throw unavailable();
        }
        return key ? undefined : await readBoundedJson(response, 512 * 1024);
      },
      catch: (error) =>
        error instanceof NotFoundError ? error : unavailable(),
    });
  const read = <S extends Schema.Decoder<unknown, never>>(
    path: string,
    schema: S
  ) =>
    request(path).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(schema)),
      Effect.mapError((error) =>
        error instanceof NotFoundError ? error : unavailable()
      )
    );
  return { read, resend: (path: string, key: string) => request(path, key) };
});

function pageQuery(cursor?: string) {
  const query = new URLSearchParams({ limit: "25", with_content: "false" });
  if (cursor) {
    query.set("iterator", cursor);
  }
  return query;
}
const nextCursor = (
  page: { done: boolean; iterator: string | null },
  previous?: string
) => {
  if (page.done) {
    return Effect.succeed(null);
  }
  if (!page.iterator || page.iterator === previous) {
    return Effect.fail(unavailable());
  }
  return Effect.succeed(page.iterator);
};

export const listCompletionEvents = Effect.fn("listCompletionEvents")(
  function* (input: Subscription, cursor?: string) {
    const app = yield* application(input);
    const query = pageQuery(cursor);
    query.set("event_types", input.eventType);
    const page = yield* app.read("/msg?" + query, messages);
    if (page.data.some((item) => item.eventType !== input.eventType)) {
      return yield* unavailable();
    }
    return {
      data: page.data.map((item) => ({
        id: item.eventId,
        type: item.eventType,
        timestamp: item.timestamp,
      })),
      nextCursor: yield* nextCursor(page, cursor),
    };
  }
);

const lookup = Effect.fnUntraced(function* (input: Event) {
  const app = yield* application(input);
  const item = yield* app.read(
    "/msg/" + input.eventId + "?with_content=true",
    messageWithPayload
  );
  if (
    item.eventId !== input.eventId ||
    item.eventType !== input.eventType ||
    !item.payload
  ) {
    return yield* missing();
  }
  const payload = yield* Schema.decodeUnknownEffect(completion)(item.payload, {
    onExcessProperty: "error",
  }).pipe(Effect.mapError(missing));
  if (
    payload.workspaceId !== input.workspaceId ||
    payload.id !== item.eventId ||
    payload.type !== item.eventType
  ) {
    return yield* missing();
  }
  return { app, item, payload };
});
const statuses = ["succeeded", "pending", "failed", "sending"] as const;
export const listCompletionAttempts = Effect.fn("listCompletionAttempts")(
  function* (input: Event, cursor?: string) {
    const { app, item } = yield* lookup(input);
    const page = yield* app.read(
      "/attempt/msg/" + item.id + "?" + pageQuery(cursor),
      attempts
    );
    if (page.data.some((entry) => entry.msgId !== item.id)) {
      return yield* unavailable();
    }
    return {
      data: page.data.map((entry) => ({
        id: entry.id,
        endpointId: entry.endpointId,
        timestamp: entry.timestamp,
        status: statuses[entry.status],
        trigger:
          entry.triggerType === 0
            ? ("scheduled" as const)
            : ("manual" as const),
        httpStatus: entry.responseStatusCode || null,
        durationMs: entry.responseDurationMs,
      })),
      nextCursor: yield* nextCursor(page, cursor),
    };
  }
);

export const replayCompletion = Effect.fn("replayCompletion")(function* <E, R>(
  input: Event,
  attemptId: string,
  reauthorize: Effect.Effect<void, E, R>
) {
  const { app, item, payload } = yield* lookup(input);
  const path = "/msg/" + item.id;
  const source = yield* app.read(path + "/attempt/" + attemptId, delivery);
  if (source.id !== attemptId || source.msgId !== item.id) {
    return yield* missing();
  }
  if (source.status !== 2) {
    return yield* conflict();
  }
  const current = yield* app.read("/endpoint/" + source.endpointId, endpoint);
  if (
    current.id !== source.endpointId ||
    current.disabled ||
    current.channels?.length ||
    current.url !== source.url ||
    !current.url.startsWith("https://") ||
    (current.filterTypes && !current.filterTypes.includes(input.eventType))
  ) {
    return yield* conflict();
  }
  const sql = yield* SqlClient.SqlClient;
  const active = yield* (
    payload.type === "post.completed"
      ? sql`SELECT p.id FROM posts p JOIN post_revisions r ON r.post_id=p.id
           WHERE p.workspace_id=${input.workspaceId} AND p.id=${payload.data.postId} AND r.id=${payload.data.revisionId} AND p.deleted_at IS NULL`
      : sql`SELECT id FROM connections WHERE workspace_id=${input.workspaceId} AND id=${payload.data.connectionId}
           AND disconnected_at IS NULL AND (expires_at IS NULL OR expires_at>now())`
  ).pipe(Effect.orDie);
  if (!active.length) {
    return yield* missing();
  }
  const key = yield* Effect.promise(() =>
    sha256Hex(
      JSON.stringify([input.workspaceId, item.id, source.id, source.endpointId])
    )
  );
  yield* reauthorize;
  yield* app.resend(
    path + "/endpoint/" + source.endpointId + "/resend",
    "replay-" + key
  );
  return { accepted: true as const, eventId: input.eventId, attemptId };
});
