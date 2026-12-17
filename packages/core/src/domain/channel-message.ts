import { Schema } from "effect";
import { ChannelMessageContent } from "./content";

const Key = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100));
const Version = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1)
);
const DestinationIds = Schema.Array(
  Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100))
).check(Schema.isMinLength(1), Schema.isMaxLength(20));

export const ChannelProvider = Schema.Literals([
  "telegram",
  "discord",
  "slack",
]);
export type ChannelProvider = typeof ChannelProvider.Type;

export const ChannelMessageCreate = Schema.Struct({
  content: ChannelMessageContent,
  idempotencyKey: Key,
});
export const ChannelMessageSave = Schema.Struct({
  content: ChannelMessageContent,
  expectedVersion: Version,
});
/** Operation options shared by every destination in one send command. */
export const ChannelSendOptions = Schema.Struct({
  disableLinkPreview: Schema.optional(Schema.Boolean),
  silent: Schema.optional(Schema.Boolean),
});
export type ChannelSendOptions = typeof ChannelSendOptions.Type;
export const ChannelMessageSend = Schema.Struct({
  expectedVersion: Version,
  destinationIds: DestinationIds,
  options: ChannelSendOptions,
  scheduledAt: Schema.optional(Schema.String),
  idempotencyKey: Key,
});
/** Explicitly apply the selected draft revision to already sent messages. */
export const ChannelMessageEdit = Schema.Struct({
  expectedVersion: Version,
  destinationIds: DestinationIds,
  idempotencyKey: Key,
});
/**
 * Operator resolution of an unknown outcome. Telegram offers no read-back of
 * a sent message, so the operator states what the destination shows.
 */
export const ChannelDeliveryResolve = Schema.Union([
  Schema.Struct({
    outcome: Schema.Literal("sent"),
    remoteMessageId: Schema.String.check(
      Schema.isPattern(/^(?:[1-9]\d{0,19}|[1-9]\d{8,11}\.\d{6})$/)
    ),
  }),
  Schema.Struct({ outcome: Schema.Literal("not_sent") }),
]);
export const ChannelDeliveryStatus = Schema.Literals([
  "queued",
  "running",
  "succeeded",
  "failed",
  "unknown",
  "cancelled",
]);
export const ChannelDeliveryView = Schema.Struct({
  id: Schema.String,
  messageId: Schema.String,
  destinationId: Schema.String,
  revisionId: Schema.String,
  revisionNumber: Version,
  selectedContent: Schema.optional(ChannelMessageContent),
  operation: Schema.Literals(["send", "edit"]),
  sendDeliveryId: Schema.NullOr(Schema.String),
  options: ChannelSendOptions,
  status: ChannelDeliveryStatus,
  scheduledAt: Schema.String,
  remoteMessageIds: Schema.Array(Schema.String),
  remoteUrl: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  updatedAt: Schema.String,
});
export type ChannelDeliveryView = typeof ChannelDeliveryView.Type;
export const ChannelMessageView = Schema.Struct({
  id: Schema.String,
  workspaceId: Schema.String,
  draftVersion: Version,
  draftRevisionId: Schema.String,
  content: ChannelMessageContent,
  deliveries: Schema.Array(ChannelDeliveryView),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type ChannelMessageView = typeof ChannelMessageView.Type;
export const ChannelConnectionView = Schema.Struct({
  id: Schema.String,
  workspaceId: Schema.String,
  provider: ChannelProvider,
  name: Schema.String,
  connectedAt: Schema.String,
});
export type ChannelConnectionView = typeof ChannelConnectionView.Type;
export const ChannelDestinationView = Schema.Struct({
  id: Schema.String,
  connectionId: Schema.String,
  provider: ChannelProvider,
  kind: Schema.Literals(["channel", "group", "topic"]),
  title: Schema.String,
  remoteChatId: Schema.String,
  remoteThreadId: Schema.NullOr(Schema.String),
  canEdit: Schema.Boolean,
  verifiedAt: Schema.String,
});
export type ChannelDestinationView = typeof ChannelDestinationView.Type;
export const SlackBotConnect = Schema.Struct({ botToken: Schema.String });
export const DiscordWebhookConnect = Schema.Struct({
  webhookUrl: Schema.String.check(Schema.isMaxLength(300)),
});
export const TelegramBotConnect = Schema.Struct({
  botToken: Schema.String.check(
    Schema.isMaxLength(200),
    Schema.isPattern(/^\d{1,20}:[A-Za-z0-9_-]{20,100}$/)
  ),
});
export const ChannelDestinationAdd = Schema.Struct({
  /** `@publicusername` or a numeric chat ID such as `-1001234567890`. */
  chatId: Schema.String.check(
    Schema.isPattern(
      /^(?:@[A-Za-z][A-Za-z0-9_]{3,31}|[CG][A-Z0-9]{8,19}|-?[1-9]\d{0,19})$/
    )
  ),
  /** Forum topic (message thread) inside a supergroup. */
  threadId: Schema.optional(
    Schema.Number.check(
      Schema.isInt(),
      Schema.isGreaterThan(0),
      Schema.isLessThanOrEqualTo(2_147_483_647)
    )
  ),
});
