import {
  buildTelegramEdit,
  buildTelegramSend,
  isTelegramNotModified,
  type TelegramAttachment,
  type TelegramEntity,
  type TelegramFailure,
  type TelegramRequestShape,
  telegramMessageIds,
  telegramRequest,
} from "@delulu/communication-telegram";
import type { ChannelFormatSpan } from "@delulu/core/domain/channel-message-format";
import { Context, Effect, Layer, Schema } from "effect";
import {
  type ChannelDeliveryAdapter,
  ChannelDeliveryError,
  type ChannelDestinationTarget,
  type ChannelMedia,
  type PreparedChannelMessage,
} from "./channel-delivery";

const MAX_TEXT = 4096;
const numericChatId = /^-?\d+$/;
const MAX_CAPTION = 1024;
const MAX_ENTITIES = 100;
const MAX_ALBUM = 10;
const MAX_PHOTO_URL_BYTES = 5 * 1024 * 1024;
const MAX_FILE_URL_BYTES = 20 * 1024 * 1024;
/** Telegram only fetches these document types from a URL. */
const urlDocumentTypes = new Set([
  "application/pdf",
  "application/zip",
  "image/gif",
]);

export class TelegramApiError extends Schema.TaggedError<TelegramApiError>()(
  "TelegramApiError",
  {
    status: Schema.Number,
    delivery: Schema.Literals(["not_sent", "unknown"]),
    reason: Schema.String,
    description: Schema.optional(Schema.String),
    retryAfterMs: Schema.optional(Schema.Number),
  }
) {}

/** The Bot API transport. Tests replace it; it never exposes the token. */
export class TelegramBotApi extends Context.Service<
  TelegramBotApi,
  {
    readonly request: (
      token: string,
      call: TelegramRequestShape
    ) => Effect.Effect<unknown, TelegramApiError>;
  }
>()("@delulu/services/TelegramBotApi") {
  static readonly layer = Layer.succeed(
    TelegramBotApi,
    TelegramBotApi.of({
      request: (token, call) =>
        Effect.tryPromise({
          try: () =>
            telegramRequest<unknown>(token, call.method, call.body, 30_000),
          catch: () =>
            new TelegramApiError({
              status: 0,
              delivery: "unknown",
              reason: "network_error",
            }),
        }).pipe(
          Effect.flatMap((result) =>
            result.ok
              ? Effect.succeed(result.result)
              : Effect.fail(fromFailure(result))
          )
        ),
    })
  );
}

const fromFailure = (failure: TelegramFailure) =>
  new TelegramApiError({
    status: failure.status,
    delivery: failure.delivery,
    reason: failure.reason,
    ...(failure.description ? { description: failure.description } : {}),
    ...(failure.retryAfterMs === undefined
      ? {}
      : { retryAfterMs: failure.retryAfterMs }),
  });

export const isNotModified = (error: TelegramApiError) =>
  isTelegramNotModified({
    ok: false,
    status: error.status,
    delivery: error.delivery,
    reason: "rejected",
    ...(error.description ? { description: error.description } : {}),
  });

/** User-facing text for a provider failure. Never includes credentials. */
export const describeTelegramError = (error: TelegramApiError): string => {
  const detail = error.description ? ` (${error.description})` : "";
  if (error.delivery === "unknown") {
    return `Telegram did not confirm the result${detail}. Check the destination before taking further action.`;
  }
  if (error.reason === "rate_limited") {
    return `Telegram rate limited this bot${detail}. Nothing was sent.`;
  }
  if (error.status === 401 || error.reason === "invalid_token") {
    return "Telegram rejected the bot token. Reconnect the bot. Nothing was sent.";
  }
  return `Telegram rejected the request${detail}. Nothing was sent.`;
};

const entityTypes: Record<ChannelFormatSpan["type"], TelegramEntity["type"]> = {
  bold: "bold",
  italic: "italic",
  strikethrough: "strikethrough",
  code: "code",
  pre: "pre",
  link: "text_link",
};
export const telegramEntities = (
  spans: readonly ChannelFormatSpan[]
): TelegramEntity[] =>
  spans.map((span) => ({
    type: entityTypes[span.type],
    offset: span.offset,
    length: span.length,
    ...(span.type === "link" ? { url: span.url } : {}),
    ...(span.type === "pre" && span.language
      ? { language: span.language }
      : {}),
  }));

const attachmentKind = (
  media: ChannelMedia
): TelegramAttachment["kind"] | null => {
  if (media.mimeType === "image/gif") {
    return "document";
  }
  if (media.mediaType === "image") {
    return "photo";
  }
  if (media.mediaType === "video") {
    return media.mimeType === "video/mp4" ? "video" : null;
  }
  return media.mimeType && urlDocumentTypes.has(media.mimeType)
    ? "document"
    : null;
};

const attachments = (message: PreparedChannelMessage): TelegramAttachment[] =>
  message.media.map((media) => ({
    kind: attachmentKind(media)!,
    url: media.url,
  }));

const textIssues = (message: PreparedChannelMessage, hasMedia: boolean) => {
  const issues: string[] = [];
  const { text, spans } = message.formatted;
  if (hasMedia ? text.length > MAX_CAPTION : text.length > MAX_TEXT) {
    issues.push(
      hasMedia
        ? `Telegram captions are limited to ${MAX_CAPTION} characters with attachments`
        : `Telegram messages are limited to ${MAX_TEXT} characters`
    );
  }
  if (!(hasMedia || text.trim())) {
    issues.push("Telegram messages need text or an attachment");
  }
  if (spans.length > MAX_ENTITIES) {
    issues.push(`Telegram allows at most ${MAX_ENTITIES} formatted ranges`);
  }
  return issues;
};

const validateSend = (message: PreparedChannelMessage): string[] => {
  const issues = textIssues(message, message.media.length > 0);
  if (message.media.length > MAX_ALBUM) {
    issues.push(`Telegram albums hold at most ${MAX_ALBUM} attachments`);
  }
  const kinds = new Set<string>();
  for (const media of message.media) {
    const kind = attachmentKind(media);
    if (!media.url.startsWith("https://")) {
      issues.push("Telegram attachments need a public HTTPS media URL");
    }
    if (kind === null) {
      issues.push(
        media.mediaType === "video"
          ? "Telegram videos must be MP4 files"
          : "Telegram can only fetch PDF, ZIP or GIF documents by URL"
      );
      continue;
    }
    kinds.add(kind);
    const limit = kind === "photo" ? MAX_PHOTO_URL_BYTES : MAX_FILE_URL_BYTES;
    if (media.sizeBytes > limit) {
      issues.push(
        kind === "photo"
          ? "Telegram photos sent by URL are limited to 5 MB"
          : "Telegram videos and documents sent by URL are limited to 20 MB"
      );
    }
  }
  if (message.media.length > 1 && kinds.has("document") && kinds.size > 1) {
    issues.push(
      "Telegram albums cannot mix documents or GIFs with photos and videos"
    );
  }
  return [...new Set(issues)];
};

const sameMedia = (a: readonly ChannelMedia[], b: readonly ChannelMedia[]) =>
  a.length === b.length && a.every((media, index) => media.id === b[index]!.id);

const failure = (error: TelegramApiError) =>
  new ChannelDeliveryError({
    message: describeTelegramError(error),
    outcome: error.delivery === "not_sent" ? "rejected" : "unknown",
    ...(error.reason === "rate_limited" && error.retryAfterMs !== undefined
      ? { retryAfterMs: error.retryAfterMs }
      : {}),
  });

/** Link members can open; Telegram has public links only for supergroups and channels. */
export const telegramMessageUrl = (chatId: string, messageId: string) =>
  chatId.startsWith("-100")
    ? `https://t.me/c/${chatId.slice(4)}/${messageId}`
    : null;

// Non-inline Bot API calls return the actual messages, including their chat.
function confirmedMessages(
  result: unknown,
  destination: ChannelDestinationTarget,
  count: number
) {
  const album = count > 1;
  const ids = telegramMessageIds(result);
  if (
    !ids ||
    ids.length !== count ||
    new Set(ids).size !== count ||
    Array.isArray(result) !== album
  ) {
    return null;
  }
  const messages = (Array.isArray(result) ? result : [result]) as {
    chat?: { id?: number };
    message_thread_id?: number;
    media_group_id?: string;
  }[];
  const group = messages[0]?.media_group_id;
  if (album && !(typeof group === "string" && group.length > 0)) {
    return null;
  }
  return messages.every(
    (m) =>
      Number.isSafeInteger(m.chat?.id) &&
      String(m.chat?.id) === destination.remoteChatId &&
      (destination.remoteThreadId === null ||
        (Number.isSafeInteger(m.message_thread_id) &&
          String(m.message_thread_id) === destination.remoteThreadId)) &&
      (!album || m.media_group_id === group)
  )
    ? ids
    : null;
}

const unconfirmed = () =>
  new ChannelDeliveryError({
    message:
      "Telegram returned an unconfirmed receipt. Check the destination before taking further action.",
    outcome: "unknown",
  });

export const makeTelegramAdapter = (
  api: TelegramBotApi["Service"]
): ChannelDeliveryAdapter => ({
  validateSend,
  validateEdit: (sent, next, destination) => {
    const issues: string[] = [];
    if (!destination.canEdit) {
      issues.push("This destination does not allow editing sent messages");
    }
    if (!sameMedia(sent.media, next.media)) {
      issues.push(
        "Telegram edits can change text only. Send a new message to change attachments."
      );
    }
    if (sent.replyToMessageId !== next.replyToMessageId) {
      issues.push("The reply target cannot change after sending");
    }
    return [...issues, ...textIssues(next, sent.media.length > 0)];
  },
  send: ({
    beforeWrite,
    credentials,
    destination,
    message,
    options,
    replyToRemoteId,
  }) =>
    Effect.andThen(beforeWrite, () =>
      api
        .request(
          credentials,
          buildTelegramSend({
            chatId: destination.remoteChatId,
            threadId: destination.remoteThreadId,
            text: message.formatted.text,
            entities: telegramEntities(message.formatted.spans),
            attachments: attachments(message),
            disableLinkPreview: options.disableLinkPreview,
            silent: options.silent,
            replyToMessageId: replyToRemoteId,
          })
        )
        .pipe(
          Effect.mapError(failure),
          Effect.flatMap((result) => {
            const ids = confirmedMessages(
              result,
              destination,
              Math.max(1, message.media.length)
            );
            return ids
              ? Effect.succeed({
                  remoteMessageIds: ids,
                  remoteUrl: telegramMessageUrl(
                    destination.remoteChatId,
                    ids[0]!
                  ),
                })
              : Effect.fail(unconfirmed());
          })
        )
    ),
  edit: ({
    beforeWrite,
    credentials,
    destination,
    message,
    remoteMessageIds,
    options,
  }) =>
    Effect.andThen(beforeWrite, () =>
      api
        .request(
          credentials,
          buildTelegramEdit({
            chatId: destination.remoteChatId,
            messageId: remoteMessageIds[0]!,
            text: message.formatted.text,
            entities: telegramEntities(message.formatted.spans),
            hasMedia: message.media.length > 0,
            disableLinkPreview: options.disableLinkPreview,
          })
        )
        .pipe(
          Effect.flatMap((result) =>
            confirmedMessages(result, destination, 1)?.[0] ===
            remoteMessageIds[0]
              ? Effect.void
              : Effect.fail(unconfirmed())
          ),
          Effect.catchTag("TelegramApiError", (error) =>
            isNotModified(error) ? Effect.void : Effect.fail(failure(error))
          )
        )
    ),
});

const Bot = Schema.Struct({
  id: Schema.Number,
  is_bot: Schema.Literal(true),
  username: Schema.String,
});
const sendPermissions = {
  can_send_messages: Schema.optional(Schema.Boolean),
  can_send_photos: Schema.optional(Schema.Boolean),
  can_send_videos: Schema.optional(Schema.Boolean),
  can_send_documents: Schema.optional(Schema.Boolean),
};
const Chat = Schema.Struct({
  username: Schema.optional(Schema.String),
  active_usernames: Schema.optional(Schema.Array(Schema.String)),
  id: Schema.Number,
  type: Schema.Literals(["private", "group", "supergroup", "channel"]),
  title: Schema.optional(Schema.String),
  is_forum: Schema.optional(Schema.Boolean),
  permissions: Schema.optional(Schema.Struct(sendPermissions)),
});
const Member = Schema.Struct({
  status: Schema.String,
  user: Schema.Struct({ id: Schema.Number, is_bot: Schema.Literal(true) }),
  is_member: Schema.optional(Schema.Boolean),
  can_post_messages: Schema.optional(Schema.Boolean),
  ...sendPermissions,
});

export type TelegramVerifyError =
  | { readonly _tag: "invalid"; readonly message: string }
  | { readonly _tag: "unavailable"; readonly retryAfterMs?: number };

const decodeReply =
  <S extends Schema.Decoder<unknown, never>>(schema: S) =>
  (value: unknown) =>
    Schema.decodeUnknownEffect(schema)(value).pipe(
      Effect.mapError((): TelegramVerifyError => ({ _tag: "unavailable" }))
    );
const verifyFailure = (error: TelegramApiError): TelegramVerifyError =>
  error.reason === "rate_limited"
    ? { _tag: "unavailable", retryAfterMs: error.retryAfterMs }
    : error.delivery === "not_sent"
      ? {
          _tag: "invalid",
          message:
            error.status === 401 || error.reason === "invalid_token"
              ? "Telegram rejected this bot token"
              : `Telegram could not find this chat for the bot${error.description ? ` (${error.description})` : ""}. Add the bot to the chat first.`,
        }
      : { _tag: "unavailable" };

/** Confirm the token belongs to a bot and return its identity. */
export const verifyTelegramBot = (
  api: TelegramBotApi["Service"],
  token: string
) =>
  api.request(token, { method: "getMe", body: {} }).pipe(
    Effect.mapError(verifyFailure),
    Effect.flatMap(decodeReply(Bot)),
    Effect.flatMap((bot) =>
      Number.isSafeInteger(bot.id) && bot.id > 0
        ? Effect.succeed({
            accountId: String(bot.id),
            name: "@" + bot.username,
          })
        : Effect.fail<TelegramVerifyError>({ _tag: "unavailable" })
    )
  );

/**
 * Resolve a chat and confirm the bot can post there: an administrator with
 * `can_post_messages` in channels, or a member allowed to send in groups.
 */
export const verifyTelegramDestination = Effect.fnUntraced(function* (
  api: TelegramBotApi["Service"],
  input: {
    readonly token: string;
    readonly botId: string;
    readonly chatId: string;
    readonly threadId: number | undefined;
    readonly media?: readonly ChannelMedia[];
  }
) {
  const invalid = (message: string): TelegramVerifyError => ({
    _tag: "invalid",
    message,
  });
  const chatParam = numericChatId.test(input.chatId)
    ? Number(input.chatId)
    : input.chatId;
  if (
    (typeof chatParam === "number" && !Number.isSafeInteger(chatParam)) ||
    !Number.isSafeInteger(Number(input.botId)) ||
    Number(input.botId) <= 0
  ) {
    return yield* Effect.fail(
      invalid("Invalid Telegram chat or bot identifier")
    );
  }
  const bot = yield* verifyTelegramBot(api, input.token);
  if (bot.accountId !== input.botId) {
    return yield* Effect.fail(
      invalid("The Telegram bot changed. Reconnect the selected bot.")
    );
  }
  const chat = yield* api
    .request(input.token, { method: "getChat", body: { chat_id: chatParam } })
    .pipe(Effect.mapError(verifyFailure), Effect.flatMap(decodeReply(Chat)));
  const matches =
    typeof chatParam === "number"
      ? chat.id === chatParam
      : [chat.username, ...(chat.active_usernames ?? [])].some(
          (name) => name && "@" + name.toLowerCase() === chatParam.toLowerCase()
        );
  if (!(Number.isSafeInteger(chat.id) && matches)) {
    return yield* Effect.fail(
      invalid("Telegram returned a different chat. Verify the destination.")
    );
  }
  if (chat.type === "private") {
    return yield* Effect.fail(
      invalid("Choose a channel or group, not a private chat")
    );
  }
  if (
    input.threadId !== undefined &&
    !(chat.type === "supergroup" && chat.is_forum)
  ) {
    return yield* Effect.fail(
      invalid("Topics are only available in forum supergroups")
    );
  }
  const member = yield* api
    .request(input.token, {
      method: "getChatMember",
      body: { chat_id: chat.id, user_id: Number(input.botId) },
    })
    .pipe(Effect.mapError(verifyFailure), Effect.flatMap(decodeReply(Member)));
  if (String(member.user.id) !== input.botId) {
    return yield* Effect.fail(
      invalid("Telegram returned permissions for a different bot")
    );
  }
  if (chat.type === "channel") {
    if (
      !(member.status === "administrator" && member.can_post_messages === true)
    ) {
      return yield* Effect.fail(
        invalid(
          "Make the bot a channel administrator with permission to post messages"
        )
      );
    }
  } else if (member.status !== "administrator" && member.status !== "creator") {
    const permissions =
      member.status === "member"
        ? chat.permissions
        : member.status === "restricted" && member.is_member
          ? member
          : undefined;
    if (!permissions?.can_send_messages) {
      return yield* Effect.fail(
        invalid("The bot is not allowed to send messages in this group")
      );
    }
    for (const media of input.media ?? []) {
      const kind = attachmentKind(media);
      const allowed =
        kind === "photo"
          ? permissions.can_send_photos
          : kind === "video"
            ? permissions.can_send_videos
            : kind === "document" && permissions.can_send_documents;
      if (!allowed) {
        return yield* Effect.fail(
          invalid(
            "The bot cannot send the selected attachment type in this group"
          )
        );
      }
    }
  }
  return {
    kind:
      input.threadId !== undefined
        ? ("topic" as const)
        : chat.type === "channel"
          ? ("channel" as const)
          : ("group" as const),
    remoteChatId: String(chat.id),
    remoteThreadId:
      input.threadId === undefined ? null : String(input.threadId),
    title: chat.title ?? input.chatId,
    // Bots may edit their own messages in channels, groups and topics.
    canEdit: true,
  };
});

/** Scheduled permissions can change after connection. These are reads only. */
export const verifyTelegramDelivery = Effect.fnUntraced(function* (
  api: TelegramBotApi["Service"],
  token: string,
  destination: ChannelDestinationTarget & { accountId: string },
  media: readonly ChannelMedia[]
) {
  const verified = yield* verifyTelegramDestination(api, {
    token,
    botId: destination.accountId,
    chatId: destination.remoteChatId,
    threadId:
      destination.remoteThreadId === null
        ? undefined
        : Number(destination.remoteThreadId),
    media,
  }).pipe(
    Effect.mapError(
      (error) =>
        new ChannelDeliveryError({
          outcome: "rejected",
          message:
            error._tag === "invalid"
              ? error.message
              : "Telegram permissions could not be verified. Nothing was sent.",
          ...(error._tag === "unavailable" && error.retryAfterMs !== undefined
            ? { retryAfterMs: error.retryAfterMs }
            : {}),
        })
    )
  );
  if (
    verified.kind !== destination.kind ||
    verified.remoteThreadId !== destination.remoteThreadId
  ) {
    return yield* new ChannelDeliveryError({
      outcome: "rejected",
      message: "The Telegram destination changed. Verify it before sending.",
    });
  }
});
