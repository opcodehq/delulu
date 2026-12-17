import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ProviderUnavailableError,
  ValidationError,
} from "@delulu/contracts";
import {
  type AuthContext,
  rolePermissions,
  TokenCipher,
  type UserId,
} from "@delulu/core";
import {
  type ChannelConnectionView,
  ChannelDeliveryResolve,
  type ChannelDeliveryView,
  ChannelDestinationAdd,
  type ChannelDestinationView,
  ChannelMessageCreate,
  ChannelMessageEdit,
  ChannelMessageSave,
  ChannelMessageSend,
  type ChannelMessageView,
  type ChannelProvider,
  type ChannelSendOptions,
  DiscordWebhookConnect,
  SlackBotConnect,
  TelegramBotConnect,
} from "@delulu/core/domain/channel-message";
import { formatChannelText } from "@delulu/core/domain/channel-message-format";
import { ChannelMessageContent } from "@delulu/core/domain/content";
import { Context, DateTime, Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import {
  type ChannelDeliveryAdapter,
  ChannelDeliveryError,
  type ChannelDestinationTarget,
  type ChannelMedia,
  type PreparedChannelMessage,
} from "./channel-delivery";
import { discordAdapter, verifyDiscordWebhook } from "./channel-discord";
import {
  slackAdapter,
  slackTimestamp,
  verifySlackBot,
  verifySlackChannel,
} from "./channel-slack";
import {
  makeTelegramAdapter,
  TelegramBotApi,
  type TelegramVerifyError,
  telegramMessageUrl,
  verifyTelegramBot,
  verifyTelegramDelivery,
  verifyTelegramDestination,
} from "./channel-telegram";
import { EntitlementPolicy } from "./entitlements";
import { JobService } from "./jobs";
import { type ProductQuotaError, QuotaGuard } from "./quota";
import {
  canonicalRequestJson,
  requestFingerprint,
} from "./request-fingerprint";
import { WorkspaceAccessService } from "./workspace-access";

type ChannelError =
  | ConflictError
  | ForbiddenError
  | NotFoundError
  | ValidationError
  | ProviderUnavailableError
  | ProductQuotaError;
type Content = typeof ChannelMessageContent.Type;
type Status = ChannelDeliveryView["status"];
interface MessageRow {
  id: string;
  workspaceId: string;
  draftVersion: number;
  draftRevisionId: string;
  content: unknown;
  createdAt: Date;
  updatedAt: Date;
}
interface DeliveryRow {
  resolvedByUserId: UserId | null;
  selectedContent?: Content | null;
  id: string;
  workspaceId: string;
  messageId: string;
  destinationId: string;
  revisionId: string;
  revisionNumber: number;
  operation: "send" | "edit";
  sendDeliveryId: string | null;
  options: ChannelSendOptions;
  status: Status;
  scheduledAt: Date;
  attempts: number;
  remoteMessageIds: string[];
  remoteUrl: string | null;
  error: string | null;
  requestFingerprint: string;
  createdByUserId: UserId;
  updatedAt: Date;
}
interface ConnectionRow {
  id: string;
  workspaceId: string;
  provider: ChannelProvider;
  accountId: string;
  name: string;
  encryptedCredentials: string;
  cipherVersion: "v1";
  connectedAt: Date;
}
interface DestinationRow {
  id: string;
  connectionId: string;
  provider: ChannelProvider;
  kind: ChannelDestinationTarget["kind"];
  remoteChatId: string;
  remoteThreadId: string | null;
  title: string;
  canEdit: boolean;
  verifiedAt: Date;
}
type EligibleDestination = DestinationRow & {
  accountId: string;
  encryptedCredentials: string;
  cipherVersion: "v1";
};

/** Auto-retry only definite rate limits, briefly; anything else is explicit. */
const MAX_RATE_LIMIT_ATTEMPTS = 3;
const MAX_RATE_LIMIT_WAIT_MS = 15 * 60 * 1000;
const STALE_RUNNING =
  "Execution stopped without a confirmed outcome. Check the destination before taking further action.";

const publicDelivery = (row: DeliveryRow): ChannelDeliveryView => ({
  id: row.id,
  messageId: row.messageId,
  destinationId: row.destinationId,
  revisionId: row.revisionId,
  revisionNumber: row.revisionNumber,
  ...(row.selectedContent ? { selectedContent: row.selectedContent } : {}),
  operation: row.operation,
  sendDeliveryId: row.sendDeliveryId,
  options: row.options,
  status: row.status,
  scheduledAt: row.scheduledAt.toISOString(),
  remoteMessageIds: row.remoteMessageIds,
  remoteUrl: row.remoteUrl,
  error: row.error,
  updatedAt: row.updatedAt.toISOString(),
});
const publicConnection = (row: ConnectionRow): ChannelConnectionView => ({
  id: row.id,
  workspaceId: row.workspaceId,
  provider: row.provider,
  name: row.name,
  connectedAt: row.connectedAt.toISOString(),
});
const publicDestination = (row: DestinationRow): ChannelDestinationView => ({
  id: row.id,
  connectionId: row.connectionId,
  provider: row.provider,
  kind: row.kind,
  title: row.title,
  remoteChatId: row.remoteChatId,
  remoteThreadId: row.remoteThreadId,
  canEdit: row.canEdit,
  verifiedAt: row.verifiedAt.toISOString(),
});
const invalid = (message: string, path = "channelMessage") =>
  new ValidationError({ message, issues: [{ path, message }] });
const conflict = (message: string) =>
  new ConflictError({ resource: "channel_message", message });
const notFound = (resource: string, message: string) =>
  new NotFoundError({ resource, message });
const decode = <S extends Schema.Decoder<unknown, never>>(
  schema: S,
  value: unknown
) =>
  Schema.decodeUnknownEffect(schema)(value, { onExcessProperty: "error" }).pipe(
    Effect.mapError(() =>
      invalid("Invalid channel message or destination settings")
    )
  );
const verifyError = (error: TelegramVerifyError) =>
  error._tag === "invalid"
    ? invalid(error.message, "connection")
    : new ProviderUnavailableError({
        provider: "telegram",
        message: "Telegram did not answer. Try again shortly.",
        retryable: true,
      });
const pageSize = 100;
const cursorPattern = /^(\d{1,16}):([a-f0-9-]{36})$/;
const DELIVERY_SELECT =
  "SELECT d.*, r.revision_number, CASE WHEN d.status = 'unknown' THEN r.content END AS selected_content FROM channel_message_deliveries d JOIN channel_message_revisions r ON r.id = d.revision_id";

export const ChannelMessagingConfig = Context.Reference<{
  readonly enabled: boolean;
}>("@delulu/services/ChannelMessagingConfig", {
  defaultValue: () => ({ enabled: false }),
});

export class ChannelMessageService extends Context.Service<
  ChannelMessageService,
  {
    readonly list: (
      auth: AuthContext,
      workspaceId: string,
      cursor?: string
    ) => Effect.Effect<
      { data: readonly ChannelMessageView[]; nextCursor: string | null },
      ChannelError
    >;
    readonly get: (
      auth: AuthContext,
      workspaceId: string,
      id: string
    ) => Effect.Effect<ChannelMessageView, ChannelError>;
    readonly create: (
      auth: AuthContext,
      workspaceId: string,
      input: typeof ChannelMessageCreate.Type
    ) => Effect.Effect<ChannelMessageView, ChannelError>;
    readonly save: (
      auth: AuthContext,
      workspaceId: string,
      id: string,
      input: typeof ChannelMessageSave.Type
    ) => Effect.Effect<ChannelMessageView, ChannelError>;
    readonly send: (
      auth: AuthContext,
      workspaceId: string,
      id: string,
      input: typeof ChannelMessageSend.Type
    ) => Effect.Effect<{ data: readonly ChannelDeliveryView[] }, ChannelError>;
    readonly edit: (
      auth: AuthContext,
      workspaceId: string,
      id: string,
      input: typeof ChannelMessageEdit.Type
    ) => Effect.Effect<{ data: readonly ChannelDeliveryView[] }, ChannelError>;
    readonly cancel: (
      auth: AuthContext,
      workspaceId: string,
      id: string,
      deliveryId: string
    ) => Effect.Effect<ChannelDeliveryView, ChannelError>;
    readonly retry: (
      auth: AuthContext,
      workspaceId: string,
      id: string,
      deliveryId: string
    ) => Effect.Effect<ChannelDeliveryView, ChannelError>;
    readonly resolve: (
      auth: AuthContext,
      workspaceId: string,
      id: string,
      deliveryId: string,
      input: typeof ChannelDeliveryResolve.Type
    ) => Effect.Effect<ChannelDeliveryView, ChannelError>;
    readonly destinations: (
      auth: AuthContext,
      workspaceId: string
    ) => Effect.Effect<
      {
        connections: readonly ChannelConnectionView[];
        destinations: readonly ChannelDestinationView[];
        available: boolean;
        unavailableReason: string | null;
      },
      ChannelError
    >;
    readonly connectTelegram: (
      auth: AuthContext,
      workspaceId: string,
      input: typeof TelegramBotConnect.Type
    ) => Effect.Effect<ChannelConnectionView, ChannelError>;
    readonly connectDiscord: (
      auth: AuthContext,
      workspaceId: string,
      input: typeof DiscordWebhookConnect.Type
    ) => Effect.Effect<ChannelConnectionView, ChannelError>;
    readonly connectSlack: (
      auth: AuthContext,
      workspaceId: string,
      input: typeof SlackBotConnect.Type
    ) => Effect.Effect<ChannelConnectionView, ChannelError>;
    readonly disconnect: (
      auth: AuthContext,
      workspaceId: string,
      connectionId: string
    ) => Effect.Effect<{ disconnected: boolean }, ChannelError>;
    readonly addDestination: (
      auth: AuthContext,
      workspaceId: string,
      connectionId: string,
      input: typeof ChannelDestinationAdd.Type
    ) => Effect.Effect<ChannelDestinationView, ChannelError>;
    readonly removeDestination: (
      auth: AuthContext,
      workspaceId: string,
      destinationId: string
    ) => Effect.Effect<{ removed: boolean }, ChannelError>;
    /** Durable-job entry point; returns the next run time or null when done. */
    readonly executeDelivery: (
      workspaceId: string,
      deliveryId: string
    ) => Effect.Effect<number | null>;
  }
>()("@delulu/services/ChannelMessageService") {
  static readonly layer = Layer.effect(
    ChannelMessageService,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const access = yield* WorkspaceAccessService;
      const cipher = yield* TokenCipher;
      const jobs = yield* JobService;
      const quota = yield* QuotaGuard;
      const telegramApi = yield* TelegramBotApi;
      const entitlements = yield* EntitlementPolicy;
      const enabled =
        (yield* entitlements.isCommunity) ||
        (yield* ChannelMessagingConfig).enabled;
      const adapters: Record<ChannelProvider, ChannelDeliveryAdapter> = {
        telegram: makeTelegramAdapter(telegramApi),
        discord: discordAdapter,
        slack: slackAdapter,
      };
      const unavailableReason =
        "Channel messages are not available on this installation yet";
      const requireEnabled = () =>
        enabled
          ? Effect.void
          : Effect.fail(new ForbiddenError({ message: unavailableReason }));
      const lockKey = (...parts: string[]) =>
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${canonicalRequestJson(parts)}, 0))`.pipe(
          Effect.orDie
        );

      const authorize = Effect.fn("ChannelMessageService.authorize")(function* (
        auth: AuthContext,
        workspaceId: string,
        scope:
          | "posts:read"
          | "posts:write"
          | "accounts:read"
          | "accounts:write",
        direct = false
      ) {
        const actor = yield* access.require({ workspaceId, auth, scope });
        if (direct && !rolePermissions[actor.role].publishDirect) {
          return yield* new ForbiddenError({
            message: "An owner or administrator must send channel messages",
          });
        }
        return actor;
      });

      /** Resolve media and formatting; every reference must be ready in this workspace. */
      const prepare = Effect.fn("ChannelMessageService.prepare")(function* (
        workspaceId: string,
        content: Content
      ) {
        if (
          content.media.some(
            (media) =>
              media.thumbnailMediaId || media.thumbnailTimestamp !== undefined
          )
        ) {
          return yield* invalid(
            "Channel messages do not support video thumbnail settings",
            "content.media"
          );
        }
        const ids = content.media.map((media) => media.id);
        if (new Set(ids).size !== ids.length) {
          return yield* invalid("Attach each media item once", "content.media");
        }
        const rows =
          ids.length === 0
            ? []
            : yield* sql<{
                id: string;
                url: string;
                mediaType: string;
                mimeType: string | null;
                sizeBytes: string;
              }>`SELECT id, url, media_type, mime_type, size_bytes::text FROM media WHERE id IN ${sql.in(ids)} AND workspace_id = ${workspaceId} AND status = 'ready' AND deleted_at IS NULL`.pipe(
                Effect.orDie
              );
        if (rows.length !== ids.length) {
          return yield* invalid(
            "Attachments must be ready media in this workspace",
            "content.media"
          );
        }
        const byId = new Map(rows.map((row) => [row.id, row]));
        const media: ChannelMedia[] = ids.map((id) => {
          const row = byId.get(id)!;
          return {
            id,
            url: row.url,
            mediaType: row.mediaType,
            mimeType: row.mimeType,
            sizeBytes: Number(row.sizeBytes),
          };
        });
        return {
          formatted: formatChannelText(content.text, content.format),
          media,
          replyToMessageId: content.replyToMessageId ?? null,
        } satisfies PreparedChannelMessage;
      });

      const validateReplyReference = Effect.fn(
        "ChannelMessageService.validateReplyReference"
      )(function* (workspaceId: string, id: string, content: Content) {
        if (content.replyToMessageId === undefined) {
          return;
        }
        if (content.replyToMessageId === id) {
          return yield* invalid(
            "A message cannot reply to itself",
            "content.replyToMessageId"
          );
        }
        const rows =
          yield* sql`SELECT id FROM channel_messages WHERE id = ${content.replyToMessageId} AND workspace_id = ${workspaceId}`.pipe(
            Effect.orDie
          );
        if (!rows[0]) {
          return yield* invalid(
            "The reply target must be a channel message in this workspace",
            "content.replyToMessageId"
          );
        }
      });

      const sweepStale = (
        workspaceId: string,
        messageIds: readonly string[]
      ) =>
        messageIds.length === 0
          ? Effect.void
          : sql`UPDATE channel_message_deliveries SET status = 'unknown', error = ${STALE_RUNNING}, updated_at = now() WHERE workspace_id = ${workspaceId} AND message_id IN ${sql.in(messageIds)} AND status = 'running' AND updated_at < now() - interval '2 minutes'`.pipe(
              Effect.orDie,
              Effect.asVoid
            );

      const readDeliveries = Effect.fn("ChannelMessageService.readDeliveries")(
        function* (workspaceId: string, messageIds: readonly string[]) {
          if (messageIds.length === 0) {
            return new Map<string, ChannelDeliveryView[]>();
          }
          yield* sweepStale(workspaceId, messageIds);
          const rows =
            yield* sql<DeliveryRow>`${sql.literal(DELIVERY_SELECT)} WHERE d.workspace_id = ${workspaceId} AND d.message_id IN ${sql.in(messageIds)} ORDER BY d.created_at DESC, d.id`.pipe(
              Effect.orDie
            );
          const grouped = new Map<string, ChannelDeliveryView[]>();
          for (const row of rows) {
            const items = grouped.get(row.messageId) ?? [];
            items.push(publicDelivery(row));
            grouped.set(row.messageId, items);
          }
          return grouped;
        }
      );

      const toView = (
        row: MessageRow,
        deliveries: Map<string, ChannelDeliveryView[]>
      ) =>
        decode(ChannelMessageContent, row.content).pipe(
          Effect.map(
            (content): ChannelMessageView => ({
              id: row.id,
              workspaceId: row.workspaceId,
              draftVersion: row.draftVersion,
              draftRevisionId: row.draftRevisionId,
              content,
              deliveries: deliveries.get(row.id) ?? [],
              createdAt: row.createdAt.toISOString(),
              updatedAt: row.updatedAt.toISOString(),
            })
          )
        );

      const read = Effect.fn("ChannelMessageService.read")(function* (
        workspaceId: string,
        id: string
      ) {
        const rows =
          yield* sql<MessageRow>`SELECT m.*, r.content FROM channel_messages m JOIN channel_message_revisions r ON r.id = m.draft_revision_id WHERE m.id = ${id} AND m.workspace_id = ${workspaceId}`.pipe(
            Effect.orDie
          );
        if (!rows[0]) {
          return yield* notFound(
            "channel_message",
            "Channel message not found"
          );
        }
        return yield* toView(rows[0], yield* readDeliveries(workspaceId, [id]));
      });

      const readDelivery = Effect.fn("ChannelMessageService.readDelivery")(
        function* (workspaceId: string, messageId: string, deliveryId: string) {
          const rows =
            yield* sql<DeliveryRow>`${sql.literal(DELIVERY_SELECT)} WHERE d.id = ${deliveryId} AND d.message_id = ${messageId} AND d.workspace_id = ${workspaceId}`.pipe(
              Effect.orDie
            );
          if (!rows[0]) {
            return yield* notFound(
              "channel_message_delivery",
              "Delivery not found"
            );
          }
          return rows[0];
        }
      );

      const readByKey = (workspaceId: string, key: string) =>
        sql<DeliveryRow>`${sql.literal(DELIVERY_SELECT)} WHERE d.workspace_id = ${workspaceId} AND d.idempotency_key = ${key} ORDER BY d.created_at, d.id`.pipe(
          Effect.orDie
        );

      /** Active destinations with their grant; inactive or foreign IDs are absent. */
      const eligibleDestinations = (
        workspaceId: string,
        ids: readonly string[]
      ) =>
        sql<EligibleDestination>`SELECT d.id, d.connection_id, c.provider, d.kind, d.remote_chat_id, d.remote_thread_id, d.title, d.can_edit, d.verified_at, c.account_id, c.encrypted_credentials, c.cipher_version FROM channel_destinations d JOIN channel_connections c ON c.id = d.connection_id WHERE d.workspace_id = ${workspaceId} AND d.id IN ${sql.in(ids)} AND d.disconnected_at IS NULL AND c.disconnected_at IS NULL`.pipe(
          Effect.orDie
        );

      const lockedMessage = Effect.fn("ChannelMessageService.lockedMessage")(
        function* (workspaceId: string, id: string, expectedVersion?: number) {
          const rows = yield* sql<{
            draftRevisionId: string;
            draftVersion: number;
            content: unknown;
          }>`SELECT m.draft_revision_id, m.draft_version, r.content FROM channel_messages m JOIN channel_message_revisions r ON r.id = m.draft_revision_id WHERE m.id = ${id} AND m.workspace_id = ${workspaceId} FOR UPDATE OF m`.pipe(
            Effect.orDie
          );
          if (!rows[0]) {
            return yield* notFound(
              "channel_message",
              "Channel message not found"
            );
          }
          if (
            expectedVersion !== undefined &&
            rows[0].draftVersion !== expectedVersion
          ) {
            return yield* conflict(
              "This message changed. Reload the latest draft first."
            );
          }
          return {
            ...rows[0],
            content: yield* decode(ChannelMessageContent, rows[0].content),
          };
        }
      );

      const scheduleTime = Effect.fn("ChannelMessageService.scheduleTime")(
        function* (scheduledAt: string | undefined) {
          const now = yield* DateTime.now;
          const at =
            scheduledAt === undefined
              ? DateTime.toDateUtc(now)
              : new Date(scheduledAt);
          if (
            !Number.isFinite(at.getTime()) ||
            (scheduledAt !== undefined &&
              at.getTime() <= DateTime.toEpochMillis(now))
          ) {
            return yield* invalid("Choose a future send time", "scheduledAt");
          }
          return at;
        }
      );

      const enqueue = (workspaceId: string, deliveryId: string, runAt: Date) =>
        jobs.enqueue({
          workspaceId,
          payload: { _tag: "PublishChannelMessage", deliveryId },
          runAt,
          idempotencyKey: `channel-delivery:${deliveryId}`,
          maxAttempts: 1,
        });

      const insertDelivery = (input: {
        id: string;
        workspaceId: string;
        messageId: string;
        destinationId: string;
        revisionId: string;
        operation: "send" | "edit";
        sendDeliveryId: string | null;
        options: ChannelSendOptions;
        key: string;
        fingerprint: string;
        scheduledAt: Date;
        remoteMessageIds: readonly string[];
        userId: string;
      }) =>
        sql`INSERT INTO channel_message_deliveries (id, workspace_id, message_id, destination_id, revision_id, operation, send_delivery_id, options, idempotency_key, request_fingerprint, scheduled_at, remote_message_ids, created_by_user_id) VALUES (${input.id}, ${input.workspaceId}, ${input.messageId}, ${input.destinationId}, ${input.revisionId}, ${input.operation}, ${input.sendDeliveryId}, ${JSON.stringify(input.options)}::jsonb, ${input.key}, ${input.fingerprint}, ${input.scheduledAt}, ${[...input.remoteMessageIds]}::text[], ${input.userId})`.pipe(
          Effect.orDie
        );

      const list = Effect.fn("ChannelMessageService.list")(function* (
        auth: AuthContext,
        workspaceId: string,
        cursor?: string
      ) {
        yield* authorize(auth, workspaceId, "posts:read");
        const prefix = workspaceId + ":";
        const position = cursor?.startsWith(prefix)
          ? cursorPattern.exec(cursor.slice(prefix.length))
          : null;
        if (
          cursor !== undefined &&
          !(position && Number.isSafeInteger(Number(position[1])))
        ) {
          return yield* invalid("Invalid channel message cursor", "cursor");
        }
        // Preserve the microseconds PostgreSQL would lose in a JS Date.
        const before = position
          ? sql`AND (m.updated_at < 'epoch'::timestamptz + ${position[1]}::double precision * interval '1 microsecond'
           OR (m.updated_at = 'epoch'::timestamptz + ${position[1]}::double precision * interval '1 microsecond' AND m.id > ${position[2]}))`
          : sql``;
        const page = yield* sql<MessageRow & { micros: string }>`
          SELECT m.*, r.content, (extract(epoch FROM m.updated_at)*1000000)::bigint::text AS micros
          FROM channel_messages m JOIN channel_message_revisions r ON r.id = m.draft_revision_id
          WHERE m.workspace_id = ${workspaceId} ${before}
          ORDER BY m.updated_at DESC, m.id LIMIT ${pageSize + 1}`.pipe(
          Effect.orDie
        );
        const rows = page.slice(0, pageSize);
        const last = rows.at(-1);
        const deliveries = yield* readDeliveries(
          workspaceId,
          rows.map((row) => row.id)
        );
        return {
          nextCursor:
            page.length > pageSize && last
              ? prefix + last.micros + ":" + last.id
              : null,
          data: yield* Effect.forEach(rows, (row) => toView(row, deliveries)),
        };
      });

      const get = Effect.fn("ChannelMessageService.get")(function* (
        auth: AuthContext,
        workspaceId: string,
        id: string
      ) {
        yield* authorize(auth, workspaceId, "posts:read");
        return yield* read(workspaceId, id);
      });

      const create = Effect.fn("ChannelMessageService.create")(function* (
        auth: AuthContext,
        workspaceId: string,
        input: typeof ChannelMessageCreate.Type
      ) {
        yield* authorize(auth, workspaceId, "posts:write");
        yield* requireEnabled();
        const value = yield* decode(ChannelMessageCreate, input);
        return yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* quota.requireActive(workspaceId);
              yield* prepare(workspaceId, value.content);
              yield* lockKey(
                "channel-message",
                workspaceId,
                value.idempotencyKey
              );
              const existing = yield* sql<{
                id: string;
                content: unknown;
              }>`SELECT m.id, r.content FROM channel_messages m JOIN channel_message_revisions r ON r.message_id = m.id AND r.revision_number = 1 WHERE m.workspace_id = ${workspaceId} AND m.creation_key = ${value.idempotencyKey}`.pipe(
                Effect.orDie
              );
              if (existing[0]) {
                if (
                  canonicalRequestJson(existing[0].content) !==
                  canonicalRequestJson(value.content)
                ) {
                  return yield* conflict(
                    "This creation request was already used with different content"
                  );
                }
                return yield* read(workspaceId, existing[0].id);
              }
              const id = crypto.randomUUID();
              yield* validateReplyReference(workspaceId, id, value.content);
              const revisionId = crypto.randomUUID();
              yield* quota.charge({
                workspaceId,
                resource: "monthlyPosts",
                idempotencyKey: `channel-message:${id}`,
              });
              yield* sql`INSERT INTO channel_messages (id, workspace_id, draft_revision_id, draft_version, creation_key, created_by_user_id) VALUES (${id}, ${workspaceId}, ${revisionId}, 1, ${value.idempotencyKey}, ${auth.userId})`.pipe(
                Effect.orDie
              );
              yield* sql`INSERT INTO channel_message_revisions (id, message_id, revision_number, content, created_by_user_id) VALUES (${revisionId}, ${id}, 1, ${JSON.stringify(value.content)}::jsonb, ${auth.userId})`.pipe(
                Effect.orDie
              );
              return yield* read(workspaceId, id);
            })
          )
          .pipe(Effect.catchTag("SqlError", Effect.die));
      });

      const save = Effect.fn("ChannelMessageService.save")(function* (
        auth: AuthContext,
        workspaceId: string,
        id: string,
        input: typeof ChannelMessageSave.Type
      ) {
        yield* authorize(auth, workspaceId, "posts:write");
        const value = yield* decode(ChannelMessageSave, input);
        return yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* quota.requireActive(workspaceId);
              yield* prepare(workspaceId, value.content);
              yield* validateReplyReference(workspaceId, id, value.content);
              yield* lockedMessage(workspaceId, id, value.expectedVersion);
              const revisionId = crypto.randomUUID();
              yield* sql`INSERT INTO channel_message_revisions (id, message_id, revision_number, content, created_by_user_id) VALUES (${revisionId}, ${id}, ${value.expectedVersion + 1}, ${JSON.stringify(value.content)}::jsonb, ${auth.userId})`.pipe(
                Effect.orDie
              );
              yield* sql`UPDATE channel_messages SET draft_revision_id = ${revisionId}, draft_version = draft_version + 1, updated_at = now() WHERE id = ${id}`.pipe(
                Effect.orDie
              );
              return yield* read(workspaceId, id);
            })
          )
          .pipe(Effect.catchTag("SqlError", Effect.die));
      });

      /** Replay a command by key, or fail if the key carried a different request. */
      const replay = Effect.fn("ChannelMessageService.replay")(function* (
        workspaceId: string,
        key: string,
        fingerprint: string
      ) {
        const existing = yield* readByKey(workspaceId, key);
        if (existing.length === 0) {
          return null;
        }
        if (existing.some((row) => row.requestFingerprint !== fingerprint)) {
          return yield* conflict(
            "This request key was already used with different settings"
          );
        }
        return { data: existing.map(publicDelivery) };
      });

      const requireDistinct = (ids: readonly string[]) =>
        new Set(ids).size === ids.length
          ? Effect.void
          : Effect.fail(
              invalid("Select each destination once", "destinationIds")
            );

      interface ReplyTarget {
        destinationId: string;
        status: string;
        remoteMessageIds: string[];
        rootText: boolean;
      }
      const replyTargets = (
        workspaceId: string,
        messageId: string,
        destinationIds: readonly string[]
      ) =>
        sql<ReplyTarget>`SELECT d.destination_id, d.status, d.remote_message_ids,
          (r.content->>'replyToMessageId' IS NULL AND jsonb_array_length(r.content->'media') = 0) AS root_text
          FROM channel_message_deliveries d
          JOIN channel_message_revisions r ON r.message_id = d.message_id AND r.id = d.revision_id
          WHERE d.workspace_id = ${workspaceId} AND d.message_id = ${messageId}
            AND d.operation = 'send' AND d.status NOT IN ('failed','cancelled')
            AND d.destination_id IN ${sql.in(destinationIds)}`.pipe(
          Effect.orDie
        );
      const replyIssue = (
        provider: ChannelProvider,
        target: ReplyTarget | undefined
      ) => {
        if (!target) {
          return "the replied-to message was not sent here";
        }
        if (
          provider === "slack" &&
          (target.status !== "succeeded" ||
            !target.rootText ||
            target.remoteMessageIds.length !== 1 ||
            !slackTimestamp.test(target.remoteMessageIds[0]!))
        ) {
          return "Choose a confirmed top-level Slack text message as the thread parent";
        }
        return null;
      };

      const destinationIssues = (
        rows: readonly EligibleDestination[],
        issues: (row: EligibleDestination) => readonly string[]
      ) => {
        const messages = rows.flatMap((row) =>
          issues(row).map((issue) => `${row.title}: ${issue}`)
        );
        return messages.length === 0
          ? Effect.void
          : Effect.fail(
              new ValidationError({
                message: messages.join("; "),
                issues: messages.map((message) => ({
                  path: "destinationIds",
                  message,
                })),
              })
            );
      };

      const send = Effect.fn("ChannelMessageService.send")(function* (
        auth: AuthContext,
        workspaceId: string,
        id: string,
        input: typeof ChannelMessageSend.Type
      ) {
        yield* authorize(auth, workspaceId, "posts:write", true);
        yield* requireEnabled();
        const value = yield* decode(ChannelMessageSend, input);
        yield* requireDistinct(value.destinationIds);
        const fingerprint = yield* requestFingerprint({
          messageId: id,
          operation: "send",
          ...value,
        });
        return yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* quota.requireActive(workspaceId);
              yield* lockKey(
                "channel-delivery",
                workspaceId,
                value.idempotencyKey
              );
              const replayed = yield* replay(
                workspaceId,
                value.idempotencyKey,
                fingerprint
              );
              if (replayed) {
                return replayed;
              }
              // An existing send still has a receipt after its scheduled time.
              const scheduledAt = yield* scheduleTime(value.scheduledAt);
              const message = yield* lockedMessage(
                workspaceId,
                id,
                value.expectedVersion
              );
              const prepared = yield* prepare(workspaceId, message.content);
              const destinations = yield* eligibleDestinations(
                workspaceId,
                value.destinationIds
              );
              if (destinations.length !== value.destinationIds.length) {
                return yield* invalid(
                  "Choose connected destinations in this workspace",
                  "destinationIds"
                );
              }
              yield* destinationIssues(destinations, (row) =>
                adapters[row.provider].validateSend(prepared, value.options)
              );
              const live = yield* sql<{
                title: string;
              }>`SELECT dest.title FROM channel_message_deliveries d JOIN channel_destinations dest ON dest.id = d.destination_id WHERE d.message_id = ${id} AND d.destination_id IN ${sql.in(value.destinationIds)} AND d.operation = 'send' AND d.status NOT IN ('failed','cancelled')`.pipe(
                Effect.orDie
              );
              if (live[0]) {
                return yield* conflict(
                  `This message was already sent or scheduled to ${live.map((row) => row.title).join(", ")}. Edit it instead of sending again.`
                );
              }
              if (prepared.replyToMessageId) {
                const targets = yield* replyTargets(
                  workspaceId,
                  prepared.replyToMessageId,
                  value.destinationIds
                );
                const byDestination = new Map(
                  targets.map((row) => [row.destinationId, row])
                );
                yield* destinationIssues(destinations, (row) => {
                  const issue = replyIssue(
                    row.provider,
                    byDestination.get(row.id)
                  );
                  return issue ? [issue] : [];
                });
              }
              const ids: string[] = [];
              for (const destinationId of value.destinationIds) {
                const deliveryId = crypto.randomUUID();
                ids.push(deliveryId);
                yield* insertDelivery({
                  id: deliveryId,
                  workspaceId,
                  messageId: id,
                  destinationId,
                  revisionId: message.draftRevisionId,
                  operation: "send",
                  sendDeliveryId: null,
                  options: value.options,
                  key: value.idempotencyKey,
                  fingerprint,
                  scheduledAt,
                  remoteMessageIds: [],
                  userId: auth.userId,
                });
                yield* enqueue(workspaceId, deliveryId, scheduledAt);
              }
              const rows = yield* readByKey(workspaceId, value.idempotencyKey);
              return { data: rows.map(publicDelivery) };
            })
          )
          .pipe(Effect.catchTag("SqlError", Effect.die));
      });

      const edit = Effect.fn("ChannelMessageService.edit")(function* (
        auth: AuthContext,
        workspaceId: string,
        id: string,
        input: typeof ChannelMessageEdit.Type
      ) {
        yield* authorize(auth, workspaceId, "posts:write", true);
        yield* requireEnabled();
        const value = yield* decode(ChannelMessageEdit, input);
        yield* requireDistinct(value.destinationIds);
        const fingerprint = yield* requestFingerprint({
          messageId: id,
          operation: "edit",
          ...value,
        });
        const now = DateTime.toDateUtc(yield* DateTime.now);
        return yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* quota.requireActive(workspaceId);
              yield* lockKey(
                "channel-delivery",
                workspaceId,
                value.idempotencyKey
              );
              const replayed = yield* replay(
                workspaceId,
                value.idempotencyKey,
                fingerprint
              );
              if (replayed) {
                return replayed;
              }
              const message = yield* lockedMessage(
                workspaceId,
                id,
                value.expectedVersion
              );
              const next = yield* prepare(workspaceId, message.content);
              const destinations = yield* eligibleDestinations(
                workspaceId,
                value.destinationIds
              );
              if (destinations.length !== value.destinationIds.length) {
                return yield* invalid(
                  "Choose connected destinations in this workspace",
                  "destinationIds"
                );
              }
              // Read the applied revision and outstanding edits in one snapshot.
              const sends = yield* sql<
                DeliveryRow & {
                  content: unknown;
                  appliedRevisionId: string;
                  busy: boolean;
                }
              >`SELECT d.*, r.revision_number, r.content,
                  EXISTS (SELECT 1 FROM channel_message_deliveries e
                    WHERE e.send_delivery_id = d.id AND e.status IN ('queued','running','unknown')) AS busy,
                  COALESCE((SELECT e.revision_id FROM channel_message_deliveries e
                    WHERE e.send_delivery_id = d.id AND e.status = 'succeeded'
                    ORDER BY e.updated_at DESC, e.id DESC LIMIT 1), d.revision_id) AS applied_revision_id
                FROM channel_message_deliveries d JOIN channel_message_revisions r ON r.id = d.revision_id
                WHERE d.message_id = ${id} AND d.operation = 'send' AND d.status = 'succeeded'
                  AND d.destination_id IN ${sql.in(value.destinationIds)}`.pipe(
                Effect.orDie
              );
              const byDestination = new Map(
                sends.map((row) => [row.destinationId, row])
              );
              // Only the sent revision's shape matters (attachment IDs, reply);
              // media deleted since sending must not block a text edit.
              const sentContent = new Map<string, PreparedChannelMessage>();
              for (const row of sends) {
                const sent = yield* decode(ChannelMessageContent, row.content);
                sentContent.set(row.id, {
                  formatted: formatChannelText(sent.text, sent.format),
                  media: sent.media.map((media) => ({
                    id: media.id,
                    url: "",
                    mediaType: "",
                    mimeType: null,
                    sizeBytes: 0,
                  })),
                  replyToMessageId: sent.replyToMessageId ?? null,
                });
              }
              yield* destinationIssues(destinations, (row) => {
                const sent = byDestination.get(row.id);
                if (!sent) {
                  return ["only a confirmed sent message can be edited"];
                }
                if (sent.busy) {
                  return ["another edit is pending or needs reconciliation"];
                }
                if (sent.appliedRevisionId === message.draftRevisionId) {
                  return ["this revision is already applied"];
                }
                return adapters[row.provider].validateEdit(
                  sentContent.get(sent.id)!,
                  next,
                  row
                );
              });
              for (const destination of destinations) {
                const sent = byDestination.get(destination.id)!;
                const deliveryId = crypto.randomUUID();
                yield* insertDelivery({
                  id: deliveryId,
                  workspaceId,
                  messageId: id,
                  destinationId: destination.id,
                  revisionId: message.draftRevisionId,
                  operation: "edit",
                  sendDeliveryId: sent.id,
                  options: sent.options,
                  key: value.idempotencyKey,
                  fingerprint,
                  scheduledAt: now,
                  remoteMessageIds: sent.remoteMessageIds,
                  userId: auth.userId,
                });
                yield* enqueue(workspaceId, deliveryId, now);
              }
              const rows = yield* readByKey(workspaceId, value.idempotencyKey);
              return { data: rows.map(publicDelivery) };
            })
          )
          .pipe(Effect.catchTag("SqlError", Effect.die));
      });

      const lockDelivery = Effect.fn("ChannelMessageService.lockDelivery")(
        function* (workspaceId: string, id: string, deliveryId: string) {
          yield* sql`SELECT id FROM channel_messages WHERE id = ${id} AND workspace_id = ${workspaceId} FOR UPDATE`.pipe(
            Effect.orDie
          );
          const rows =
            yield* sql<DeliveryRow>`SELECT d.*, 0 AS revision_number FROM channel_message_deliveries d WHERE d.id = ${deliveryId} AND d.message_id = ${id} AND d.workspace_id = ${workspaceId} FOR UPDATE`.pipe(
              Effect.orDie
            );
          if (!rows[0]) {
            return yield* notFound(
              "channel_message_delivery",
              "Delivery not found"
            );
          }
          return rows[0];
        }
      );

      const cancel = Effect.fn("ChannelMessageService.cancel")(function* (
        auth: AuthContext,
        workspaceId: string,
        id: string,
        deliveryId: string
      ) {
        yield* authorize(auth, workspaceId, "posts:write", true);
        return yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* quota.requireActive(workspaceId);
              const delivery = yield* lockDelivery(workspaceId, id, deliveryId);
              if (
                delivery.status !== "queued" &&
                delivery.status !== "cancelled"
              ) {
                return yield* conflict(
                  "Only a delivery that has not started can be cancelled"
                );
              }
              yield* sql`UPDATE channel_message_deliveries SET status = 'cancelled', updated_at = now() WHERE id = ${deliveryId}`.pipe(
                Effect.orDie
              );
              yield* jobs.cancel(`channel-delivery:${deliveryId}`);
              return publicDelivery(
                yield* readDelivery(workspaceId, id, deliveryId)
              );
            })
          )
          .pipe(Effect.catchTag("SqlError", Effect.die));
      });

      // Older workers may already have queued a retry. Recheck at claim time too.
      const editBlocked = (delivery: DeliveryRow) =>
        sql`SELECT 1 FROM channel_message_deliveries e
            JOIN channel_message_revisions applied ON applied.id = e.revision_id
            JOIN channel_message_revisions requested ON requested.id = ${delivery.revisionId}
            WHERE e.send_delivery_id = ${delivery.sendDeliveryId} AND e.id <> ${delivery.id}
              AND (e.status IN ('queued','running','unknown') OR
                (e.status = 'succeeded' AND applied.revision_number >= requested.revision_number))
            LIMIT 1`.pipe(
          Effect.map((rows) => rows.length > 0),
          Effect.orDie
        );
      const editConflict =
        "Another edit is pending, needs reconciliation or already applied this or a newer revision.";

      const retry = Effect.fn("ChannelMessageService.retry")(function* (
        auth: AuthContext,
        workspaceId: string,
        id: string,
        deliveryId: string
      ) {
        yield* authorize(auth, workspaceId, "posts:write", true);
        yield* requireEnabled();
        return yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* quota.requireActive(workspaceId);
              const delivery = yield* lockDelivery(workspaceId, id, deliveryId);
              if (delivery.status === "queued") {
                return publicDelivery(
                  yield* readDelivery(workspaceId, id, deliveryId)
                );
              }
              if (delivery.status !== "failed") {
                return yield* conflict(
                  "Only a confirmed failure can be retried. Resolve an unknown outcome first."
                );
              }
              if (delivery.operation === "edit") {
                if (yield* editBlocked(delivery)) {
                  return yield* conflict(editConflict);
                }
              } else {
                const blocking =
                  yield* sql`SELECT id FROM channel_message_deliveries
                  WHERE id <> ${deliveryId} AND message_id = ${id} AND destination_id = ${delivery.destinationId}
                    AND operation = 'send' AND status NOT IN ('failed','cancelled')`.pipe(
                    Effect.orDie
                  );
                if (blocking[0]) {
                  return yield* conflict(
                    "Another delivery to this destination is unresolved"
                  );
                }
              }
              // Attempts are monotonic so a late worker cannot finish a manual retry.
              yield* sql`UPDATE channel_message_deliveries SET status = 'queued', error = NULL, resolved_by_user_id = ${auth.userId}, updated_at = now() WHERE id = ${deliveryId}`.pipe(
                Effect.orDie
              );
              yield* enqueue(
                workspaceId,
                deliveryId,
                DateTime.toDateUtc(yield* DateTime.now)
              );
              return publicDelivery(
                yield* readDelivery(workspaceId, id, deliveryId)
              );
            })
          )
          .pipe(Effect.catchTag("SqlError", Effect.die));
      });

      const resolve = Effect.fn("ChannelMessageService.resolve")(function* (
        auth: AuthContext,
        workspaceId: string,
        id: string,
        deliveryId: string,
        input: typeof ChannelDeliveryResolve.Type
      ) {
        yield* authorize(auth, workspaceId, "posts:write", true);
        const value = yield* decode(ChannelDeliveryResolve, input);
        return yield* sql
          .withTransaction(
            Effect.gen(function* () {
              const delivery = yield* lockDelivery(workspaceId, id, deliveryId);
              if (delivery.status !== "unknown") {
                return yield* conflict(
                  "Only an unknown outcome can be resolved"
                );
              }
              if (value.outcome === "not_sent") {
                yield* sql`UPDATE channel_message_deliveries SET status = 'failed', error = 'An operator confirmed this was not applied. It can be retried.', resolved_by_user_id = ${auth.userId}, updated_at = now() WHERE id = ${deliveryId}`.pipe(
                  Effect.orDie
                );
              } else {
                if (
                  delivery.remoteMessageIds.length > 0 &&
                  delivery.remoteMessageIds[0] !== value.remoteMessageId
                ) {
                  return yield* conflict(
                    "That message ID does not match this delivery"
                  );
                }
                const destination = yield* sql<{
                  remoteChatId: string;
                  provider: ChannelProvider;
                }>`SELECT d.remote_chat_id,c.provider FROM channel_destinations d JOIN channel_connections c ON c.id=d.connection_id WHERE d.id = ${delivery.destinationId}`.pipe(
                  Effect.orDie
                );
                if (
                  (destination[0]?.provider === "slack") !==
                  slackTimestamp.test(value.remoteMessageId)
                ) {
                  return yield* invalid(
                    "Use the original provider message ID or Slack timestamp."
                  );
                }
                const ids =
                  delivery.remoteMessageIds.length > 0
                    ? delivery.remoteMessageIds
                    : [value.remoteMessageId];
                const url =
                  destination[0]?.provider === "telegram"
                    ? telegramMessageUrl(destination[0].remoteChatId, ids[0]!)
                    : null;
                yield* sql`UPDATE channel_message_deliveries SET status = 'succeeded', remote_message_ids = ${ids}::text[], remote_url = COALESCE(remote_url, ${url}), error = NULL, resolved_by_user_id = ${auth.userId}, updated_at = now() WHERE id = ${deliveryId}`.pipe(
                  Effect.orDie
                );
              }
              return publicDelivery(
                yield* readDelivery(workspaceId, id, deliveryId)
              );
            })
          )
          .pipe(Effect.catchTag("SqlError", Effect.die));
      });

      const destinations = Effect.fn("ChannelMessageService.destinations")(
        function* (auth: AuthContext, workspaceId: string) {
          yield* authorize(auth, workspaceId, "accounts:read");
          const connections =
            yield* sql<ConnectionRow>`SELECT * FROM channel_connections WHERE workspace_id = ${workspaceId} AND disconnected_at IS NULL ORDER BY connected_at, id`.pipe(
              Effect.orDie
            );
          const rows =
            yield* sql<DestinationRow>`SELECT d.*, c.provider FROM active_channel_destinations d JOIN channel_connections c ON c.id = d.connection_id WHERE d.workspace_id = ${workspaceId} ORDER BY d.title, d.id`.pipe(
              Effect.orDie
            );
          return {
            connections: connections.map(publicConnection),
            destinations: rows.map(publicDestination),
            available: enabled,
            unavailableReason: enabled ? null : unavailableReason,
          };
        }
      );

      const storeConnection = Effect.fn(
        "ChannelMessageService.storeConnection"
      )(function* (
        auth: AuthContext,
        workspaceId: string,
        provider: ChannelProvider,
        credentials: string,
        bot: { accountId: string; name: string }
      ) {
        const encrypted = yield* cipher.encrypt(credentials).pipe(Effect.orDie);
        return yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* quota.lock(workspaceId);
              yield* authorize(auth, workspaceId, "accounts:write");
              const rows =
                yield* sql<ConnectionRow>`INSERT INTO channel_connections (id, workspace_id, provider, account_id, name, encrypted_credentials, cipher_version, created_by_user_id) VALUES (${crypto.randomUUID()}, ${workspaceId}, ${provider}, ${bot.accountId}, ${bot.name}, ${encrypted.ciphertext}, ${encrypted.cipherVersion}, ${auth.userId}) ON CONFLICT (workspace_id, provider, account_id) DO UPDATE SET name = EXCLUDED.name, encrypted_credentials = EXCLUDED.encrypted_credentials, cipher_version = EXCLUDED.cipher_version, connected_at = CASE WHEN channel_connections.disconnected_at IS NULL THEN channel_connections.connected_at ELSE now() END, disconnected_at = NULL RETURNING *`.pipe(
                  Effect.orDie
                );
              return publicConnection(rows[0]!);
            })
          )
          .pipe(Effect.catchTag("SqlError", Effect.die));
      });

      const connectTelegram = Effect.fn(
        "ChannelMessageService.connectTelegram"
      )(function* (
        auth: AuthContext,
        workspaceId: string,
        input: typeof TelegramBotConnect.Type
      ) {
        yield* authorize(auth, workspaceId, "accounts:write");
        yield* requireEnabled();
        const value = yield* decode(TelegramBotConnect, input);
        const bot = yield* verifyTelegramBot(telegramApi, value.botToken).pipe(
          Effect.mapError(verifyError)
        );
        return yield* storeConnection(
          auth,
          workspaceId,
          "telegram",
          value.botToken,
          bot
        );
      });
      const connectDiscord = Effect.fn("ChannelMessageService.connectDiscord")(
        function* (
          auth: AuthContext,
          workspaceId: string,
          input: typeof DiscordWebhookConnect.Type
        ) {
          yield* authorize(auth, workspaceId, "accounts:write");
          yield* requireEnabled();
          const value = yield* decode(DiscordWebhookConnect, input);
          const hook = yield* verifyDiscordWebhook(value.webhookUrl).pipe(
            Effect.mapError((e) => invalid(e.message, "connection"))
          );
          return yield* storeConnection(
            auth,
            workspaceId,
            "discord",
            value.webhookUrl,
            hook
          );
        }
      );

      const connectSlack = Effect.fn("ChannelMessageService.connectSlack")(
        function* (
          auth: AuthContext,
          workspaceId: string,
          input: typeof SlackBotConnect.Type
        ) {
          yield* authorize(auth, workspaceId, "accounts:write");
          yield* requireEnabled();
          const value = yield* decode(SlackBotConnect, input);
          const bot = yield* verifySlackBot(value.botToken).pipe(
            Effect.mapError((e) => invalid(e.message, "connection"))
          );
          return yield* storeConnection(
            auth,
            workspaceId,
            "slack",
            value.botToken,
            bot
          );
        }
      );

      /** Ends a grant and its destinations; history stays, credentials are wiped. */
      const disconnect = Effect.fn("ChannelMessageService.disconnect")(
        function* (
          auth: AuthContext,
          workspaceId: string,
          connectionId: string
        ) {
          yield* authorize(auth, workspaceId, "accounts:write");
          return yield* sql
            .withTransaction(
              Effect.gen(function* () {
                yield* quota.lock(workspaceId);
                const rows = yield* sql<{
                  id: string;
                }>`UPDATE channel_connections SET disconnected_at = now(), encrypted_credentials = '' WHERE id = ${connectionId} AND workspace_id = ${workspaceId} AND disconnected_at IS NULL RETURNING id`.pipe(
                  Effect.orDie
                );
                if (rows[0]) {
                  const removed = yield* sql<{
                    id: string;
                  }>`UPDATE channel_destinations SET disconnected_at = now() WHERE connection_id = ${connectionId} AND disconnected_at IS NULL RETURNING id`.pipe(
                    Effect.orDie
                  );
                  yield* cancelQueued(removed.map((row) => row.id));
                }
                yield* quota.refreshConnections(workspaceId);
                return { disconnected: rows.length > 0 };
              })
            )
            .pipe(Effect.catchTag("SqlError", Effect.die));
        }
      );

      const cancelQueued = (destinationIds: readonly string[]) =>
        destinationIds.length === 0
          ? Effect.void
          : sql`UPDATE channel_message_deliveries SET status = 'cancelled', error = 'The destination was removed before sending', updated_at = now() WHERE destination_id IN ${sql.in(destinationIds)} AND status = 'queued'`.pipe(
              Effect.orDie,
              Effect.asVoid
            );

      const addDestination = Effect.fn("ChannelMessageService.addDestination")(
        function* (
          auth: AuthContext,
          workspaceId: string,
          connectionId: string,
          input: typeof ChannelDestinationAdd.Type
        ) {
          yield* authorize(auth, workspaceId, "accounts:write");
          yield* requireEnabled();
          const value = yield* decode(ChannelDestinationAdd, input);
          const connections =
            yield* sql<ConnectionRow>`SELECT * FROM channel_connections WHERE id = ${connectionId} AND workspace_id = ${workspaceId} AND disconnected_at IS NULL`.pipe(
              Effect.orDie
            );
          const connection = connections[0];
          if (!connection) {
            return yield* notFound(
              "channel_connection",
              "Channel connection not found"
            );
          }
          const token = yield* cipher
            .decrypt({
              ciphertext: connection.encryptedCredentials,
              cipherVersion: connection.cipherVersion,
            })
            .pipe(
              Effect.mapError(() =>
                invalid("Reconnect the channel account", "connection")
              )
            );
          const verified =
            connection.provider === "slack"
              ? yield* verifySlackChannel(
                  token,
                  value.chatId,
                  connection.accountId,
                  value.threadId
                ).pipe(Effect.mapError((e) => invalid(e.message, "connection")))
              : connection.provider === "discord"
                ? yield* verifyDiscordWebhook(token).pipe(
                    Effect.mapError((e) => invalid(e.message, "connection")),
                    Effect.flatMap((hook) =>
                      hook.accountId === connection.accountId &&
                      value.chatId === hook.channel &&
                      value.threadId === undefined
                        ? Effect.succeed({
                            kind: "channel" as const,
                            remoteChatId: hook.channel,
                            remoteThreadId: null,
                            title: hook.name + " · " + hook.channel,
                            canEdit: true,
                          })
                        : Effect.fail(
                            invalid(
                              "Enter the Discord channel ID assigned to this webhook."
                            )
                          )
                    )
                  )
                : yield* verifyTelegramDestination(telegramApi, {
                    token,
                    botId: connection.accountId,
                    chatId: value.chatId,
                    threadId: value.threadId,
                  }).pipe(Effect.mapError(verifyError));
          return yield* sql
            .withTransaction(
              Effect.gen(function* () {
                yield* quota.lock(workspaceId);
                yield* authorize(auth, workspaceId, "accounts:write");
                yield* lockKey(
                  "channel-destination",
                  connectionId,
                  verified.remoteChatId,
                  verified.remoteThreadId ?? ""
                );
                const live = yield* sql<{ unchanged: boolean }>`SELECT
                    (provider = ${connection.provider} AND account_id = ${connection.accountId}
                      AND encrypted_credentials = ${connection.encryptedCredentials}
                      AND cipher_version = ${connection.cipherVersion}) AS unchanged
                    FROM channel_connections
                    WHERE id = ${connectionId} AND workspace_id = ${workspaceId}
                      AND disconnected_at IS NULL FOR UPDATE`.pipe(
                  Effect.orDie
                );
                if (!live[0]) {
                  return yield* notFound(
                    "channel_connection",
                    "Channel connection not found"
                  );
                }
                if (!live[0].unchanged) {
                  return yield* invalid(
                    "Channel credentials changed. Verify the destination again.",
                    "connection"
                  );
                }
                const previous = yield* sql<{
                  id: string;
                  disconnectedAt: Date | null;
                }>`SELECT id, disconnected_at FROM channel_destinations WHERE connection_id = ${connectionId} AND remote_chat_id = ${verified.remoteChatId} AND COALESCE(remote_thread_id, '') = ${verified.remoteThreadId ?? ""} FOR UPDATE`.pipe(
                  Effect.orDie
                );
                const destinationId = previous[0]?.id ?? crypto.randomUUID();
                if (!previous[0] || previous[0].disconnectedAt !== null) {
                  yield* quota.charge({
                    workspaceId,
                    resource: "socialAccounts",
                    idempotencyKey: previous[0]
                      ? `channel-destination-activation:${destinationId}:${crypto.randomUUID()}`
                      : `channel-destination:${destinationId}`,
                  });
                }
                const rows = previous[0]
                  ? yield* sql<DestinationRow>`UPDATE channel_destinations SET kind = ${verified.kind}, title = ${verified.title}, can_edit = ${verified.canEdit}, verified_at = now(), disconnected_at = NULL WHERE id = ${destinationId} RETURNING *, ${connection.provider}::text AS provider`.pipe(
                      Effect.orDie
                    )
                  : yield* sql<DestinationRow>`INSERT INTO channel_destinations (id, workspace_id, connection_id, kind, remote_chat_id, remote_thread_id, title, can_edit) VALUES (${destinationId}, ${workspaceId}, ${connectionId}, ${verified.kind}, ${verified.remoteChatId}, ${verified.remoteThreadId}, ${verified.title}, ${verified.canEdit}) RETURNING *, ${connection.provider}::text AS provider`.pipe(
                      Effect.orDie
                    );
                yield* quota.refreshConnections(workspaceId);
                return publicDestination(rows[0]!);
              })
            )
            .pipe(Effect.catchTag("SqlError", Effect.die));
        }
      );

      const removeDestination = Effect.fn(
        "ChannelMessageService.removeDestination"
      )(function* (
        auth: AuthContext,
        workspaceId: string,
        destinationId: string
      ) {
        yield* authorize(auth, workspaceId, "accounts:write");
        return yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* quota.lock(workspaceId);
              const rows = yield* sql<{
                id: string;
              }>`UPDATE channel_destinations SET disconnected_at = now() WHERE id = ${destinationId} AND workspace_id = ${workspaceId} AND disconnected_at IS NULL RETURNING id`.pipe(
                Effect.orDie
              );
              yield* cancelQueued(rows.map((row) => row.id));
              yield* quota.refreshConnections(workspaceId);
              return { removed: rows.length > 0 };
            })
          )
          .pipe(Effect.catchTag("SqlError", Effect.die));
      });

      const executeDelivery = Effect.fn(
        "ChannelMessageService.executeDelivery"
      )(function* (workspaceId: string, deliveryId: string) {
        const now = yield* DateTime.now;
        // Commit the intent (`running`) before any provider call.
        const claim = yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* quota.lock(workspaceId);
              const rows =
                yield* sql<DeliveryRow>`SELECT d.*, 0 AS revision_number FROM channel_message_deliveries d WHERE d.id = ${deliveryId} AND d.workspace_id = ${workspaceId} FOR UPDATE`;
              const delivery = rows[0];
              if (
                !(delivery && ["queued", "running"].includes(delivery.status))
              ) {
                return null;
              }
              if (
                delivery.scheduledAt.getTime() > DateTime.toEpochMillis(now)
              ) {
                return delivery.scheduledAt.getTime();
              }
              if (delivery.status === "running") {
                yield* sql`UPDATE channel_message_deliveries SET status = 'unknown', error = 'The previous attempt did not return a confirmed outcome. Check the destination before taking further action.', updated_at = now() WHERE id = ${deliveryId}`;
                return null;
              }
              if (
                delivery.operation === "edit" &&
                (yield* editBlocked(delivery))
              ) {
                yield* sql`UPDATE channel_message_deliveries SET status = 'failed', error = ${editConflict}, updated_at = now() WHERE id = ${deliveryId}`;
                return null;
              }
              yield* sql`UPDATE channel_message_deliveries SET status = 'running', attempts = attempts + 1, updated_at = now() WHERE id = ${deliveryId}`;
              return { ...delivery, attempts: delivery.attempts + 1 };
            })
          )
          .pipe(Effect.orDie);
        if (claim === null || typeof claim === "number") {
          return claim;
        }
        const owned = sql`id = ${deliveryId} AND attempts = ${claim.attempts}`;
        const finish = (status: Status, error: string | null) =>
          sql`UPDATE channel_message_deliveries SET status = ${status}, error = ${error}, updated_at = now()
            WHERE ${owned} AND status IN ('running','unknown')`.pipe(
            Effect.orDie,
            Effect.asVoid
          );
        const checkPublisher = authorize(
          {
            // A manual retry is authorized by the operator who requeued it.
            userId: claim.resolvedByUserId ?? claim.createdByUserId,
            credential: "session",
            scopes: "full",
          },
          workspaceId,
          "posts:write",
          true
        );
        const prepared = yield* Effect.gen(function* () {
          yield* requireEnabled();
          yield* checkPublisher;
          const destination = (yield* eligibleDestinations(workspaceId, [
            claim.destinationId,
          ]))[0];
          if (!destination) {
            return yield* invalid("The destination is no longer connected");
          }
          const revisions = yield* sql<{
            content: unknown;
          }>`SELECT content FROM channel_message_revisions WHERE id = ${claim.revisionId} AND message_id = ${claim.messageId}`.pipe(
            Effect.orDie
          );
          const message = yield* prepare(
            workspaceId,
            yield* decode(ChannelMessageContent, revisions[0]?.content)
          );
          const adapter = adapters[destination.provider];
          let replyToRemoteId: string | null = null;
          if (claim.operation === "send") {
            const issues = adapter.validateSend(message, claim.options);
            if (issues.length > 0) {
              return yield* invalid(issues.join("; "));
            }
            if (message.replyToMessageId) {
              const [target] = yield* replyTargets(
                workspaceId,
                message.replyToMessageId,
                [claim.destinationId]
              );
              if (
                target?.status !== "succeeded" ||
                !target.remoteMessageIds[0]
              ) {
                return yield* invalid(
                  "The replied-to message has no confirmed send to this destination"
                );
              }
              const issue = replyIssue(destination.provider, target);
              if (issue) {
                return yield* invalid(issue);
              }
              replyToRemoteId = target.remoteMessageIds[0];
            }
          }
          const credentials = yield* cipher
            .decrypt({
              ciphertext: destination.encryptedCredentials,
              cipherVersion: destination.cipherVersion,
            })
            .pipe(
              Effect.mapError(() => invalid("Reconnect the channel account"))
            );
          return {
            destination,
            message,
            adapter,
            replyToRemoteId,
            credentials,
          };
        }).pipe(Effect.result);
        if (prepared._tag === "Failure") {
          const reason =
            "message" in prepared.failure
              ? prepared.failure.message
              : "Not eligible";
          yield* finish("failed", `Nothing was sent: ${reason}`);
          return null;
        }
        const { destination, message, adapter, replyToRemoteId, credentials } =
          prepared.success;
        const beforeWrite = Effect.gen(function* () {
          if (destination.provider === "telegram") {
            yield* verifyTelegramDelivery(
              telegramApi,
              credentials,
              destination,
              message.media
            );
          }
          yield* checkPublisher.pipe(
            Effect.mapError(
              () =>
                new ChannelDeliveryError({
                  outcome: "rejected",
                  message:
                    "Publisher access changed before publishing. No write was made.",
                })
            )
          );
          // Provider checks and file downloads may outlive a disconnect or manual retry.
          // Recheck the grant and attempt without holding locks across HTTP.
          const active =
            yield* sql`SELECT 1 FROM channel_message_deliveries delivery
            JOIN channel_destinations d ON d.id=delivery.destination_id AND d.workspace_id=delivery.workspace_id
            JOIN channel_connections c ON c.id=d.connection_id AND c.workspace_id=d.workspace_id
            WHERE delivery.id=${deliveryId} AND delivery.workspace_id=${workspaceId}
              AND delivery.attempts=${claim.attempts} AND delivery.status='running'
              AND d.id=${destination.id} AND d.disconnected_at IS NULL
              AND c.id=${destination.connectionId} AND c.disconnected_at IS NULL
              AND d.remote_chat_id=${destination.remoteChatId}
              AND d.remote_thread_id IS NOT DISTINCT FROM ${destination.remoteThreadId}
              AND c.provider=${destination.provider} AND c.account_id=${destination.accountId}
              AND c.cipher_version=${destination.cipherVersion}
              AND c.encrypted_credentials=${destination.encryptedCredentials}`.pipe(
              Effect.orDie
            );
          if (!active.length) {
            return yield* new ChannelDeliveryError({
              outcome: "rejected",
              message:
                "Delivery or channel authorization changed before publishing. No write was made.",
            });
          }
        });
        if (claim.operation === "edit") {
          const result = yield* adapter
            .edit({
              beforeWrite,
              credentials,
              destination,
              message,
              remoteMessageIds: claim.remoteMessageIds,
              options: claim.options,
            })
            .pipe(Effect.result);
          yield* result._tag === "Success"
            ? finish("succeeded", null)
            : finish(
                result.failure.outcome === "rejected" ? "failed" : "unknown",
                result.failure.message
              );
          return null;
        }
        const result = yield* adapter
          .send({
            beforeWrite,
            credentials,
            destination,
            message,
            options: claim.options,
            replyToRemoteId,
          })
          .pipe(Effect.result);
        if (result._tag === "Success") {
          yield* sql`UPDATE channel_message_deliveries SET status = 'succeeded', remote_message_ids = ${[...result.success.remoteMessageIds]}::text[], remote_url = ${result.success.remoteUrl}, error = NULL, updated_at = now() WHERE ${owned} AND status IN ('running','unknown')`.pipe(
            Effect.orDie
          );
          return null;
        }
        const error = result.failure;
        if (
          error.outcome === "rejected" &&
          error.retryAfterMs !== undefined &&
          error.retryAfterMs <= MAX_RATE_LIMIT_WAIT_MS &&
          claim.attempts < MAX_RATE_LIMIT_ATTEMPTS
        ) {
          // Definitely not sent: wait for the provider's window, then run again.
          const requeued =
            yield* sql`UPDATE channel_message_deliveries SET status = 'queued', error = ${error.message}, updated_at = now() WHERE ${owned} AND status = 'running' RETURNING id`.pipe(
              Effect.orDie
            );
          if (requeued[0]) {
            return (
              DateTime.toEpochMillis(yield* DateTime.now) +
              Math.max(1000, error.retryAfterMs)
            );
          }
        }
        yield* finish(
          error.outcome === "rejected" ? "failed" : "unknown",
          error.message
        );
        return null;
      });

      return ChannelMessageService.of({
        list,
        get,
        create,
        save,
        send,
        edit,
        cancel,
        retry,
        resolve,
        destinations,
        connectTelegram,
        connectDiscord,
        connectSlack,
        disconnect,
        addDestination,
        removeDestination,
        executeDelivery,
      });
    })
  );
}
