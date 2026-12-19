export const TELEGRAM_BOT_TOKEN_PATTERN = /^\d+:[A-Za-z0-9_-]+$/;
const TOKEN_IN_TEXT = /\d{3,20}:[A-Za-z0-9_-]{20,}/g;
const MAX_RESPONSE_BYTES = 1024 * 1024;

export type TelegramMethod =
  | "sendMessage"
  | "sendPhoto"
  | "sendVideo"
  | "sendDocument"
  | "sendMediaGroup"
  | "sendChatAction"
  | "setWebhook"
  | "getWebhookInfo"
  | "getMe"
  | "getChat"
  | "getChatMember"
  | "answerCallbackQuery"
  | "setMyCommands"
  | "getFile"
  | "editMessageText"
  | "editMessageCaption"
  | "editMessageReplyMarkup";

/**
 * `not_sent`: Telegram answered with a definite rejection, or no request was
 * made, so repeating the call cannot duplicate a message. `unknown`: the
 * request may have been applied (timeout, lost connection, server error or an
 * unreadable answer) and must never be repeated automatically.
 */
export interface TelegramFailure {
  readonly ok: false;
  readonly status: number;
  readonly delivery: "not_sent" | "unknown";
  readonly reason:
    | "invalid_token"
    | "rejected"
    | "rate_limited"
    | "server_error"
    | "network_error"
    | "timeout"
    | "invalid_response";
  readonly description?: string;
  readonly retryAfterMs?: number;
}
export type TelegramResult<T> =
  | { readonly ok: true; readonly result: T }
  | TelegramFailure;

/** Remove bot tokens from any text that could reach logs, errors or users. */
export const redactTelegramSecrets = (text: string, token?: string): string => {
  const scrubbed = token ? text.split(token).join("[redacted]") : text;
  return scrubbed.replace(TOKEN_IN_TEXT, "[redacted]");
};

const definiteRejections = new Set([400, 401, 403, 404, 409, 413, 429]);

const readBody = async (response: Response): Promise<unknown> => {
  const text = await response.text();
  if (text.length > MAX_RESPONSE_BYTES) {
    throw new Error("Response limit exceeded");
  }
  return JSON.parse(text);
};

const isTimeout = (error: unknown) =>
  error instanceof Error &&
  (error.name === "TimeoutError" || error.name === "AbortError");

/**
 * One Bot API call with an explicit delivery classification. Request URLs
 * contain the token, so neither they nor raw transport errors are returned.
 */
export async function telegramRequest<T>(
  token: string,
  method: TelegramMethod,
  body: Record<string, unknown> = {},
  timeoutMs = 15_000
): Promise<TelegramResult<T>> {
  if (!TELEGRAM_BOT_TOKEN_PATTERN.test(token)) {
    return {
      ok: false,
      status: 401,
      delivery: "not_sent",
      reason: "invalid_token",
    };
  }
  let response: Response;
  try {
    response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    return {
      ok: false,
      status: 0,
      delivery: "unknown",
      reason: isTimeout(error) ? "timeout" : "network_error",
    };
  }
  let data: {
    ok?: unknown;
    result?: T;
    error_code?: unknown;
    description?: unknown;
    parameters?: { retry_after?: unknown };
  };
  try {
    data = (await readBody(response)) as typeof data;
  } catch (error) {
    return {
      ok: false,
      status: 0,
      delivery: "unknown",
      reason: isTimeout(error) ? "timeout" : "invalid_response",
    };
  }
  if (response.ok && data?.ok === true) {
    return { ok: true, result: data.result as T };
  }
  const code =
    response.status === 200
      ? typeof data?.error_code === "number" &&
        Number.isInteger(data.error_code)
        ? data.error_code
        : 502
      : response.status;
  const retryAfter = data?.parameters?.retry_after;
  const description =
    typeof data?.description === "string"
      ? redactTelegramSecrets(data.description.slice(0, 300), token)
      : undefined;
  const definite = data?.ok === false && definiteRejections.has(code);
  return {
    ok: false,
    status: code,
    delivery: definite ? "not_sent" : "unknown",
    reason: definite
      ? code === 429
        ? "rate_limited"
        : "rejected"
      : code >= 500
        ? "server_error"
        : "invalid_response",
    ...(description ? { description } : {}),
    ...(typeof retryAfter === "number" &&
    Number.isFinite(retryAfter) &&
    retryAfter >= 0
      ? { retryAfterMs: Math.ceil(retryAfter * 1000) }
      : {}),
  };
}

export interface TelegramEntity {
  readonly type:
    | "bold"
    | "italic"
    | "strikethrough"
    | "code"
    | "pre"
    | "text_link";
  readonly offset: number;
  readonly length: number;
  readonly url?: string;
  readonly language?: string;
}
export interface TelegramAttachment {
  readonly kind: "photo" | "video" | "document";
  /** Public HTTPS URL that Telegram fetches. */
  readonly url: string;
}
export interface TelegramSendInput {
  readonly chatId: string;
  readonly threadId?: string | null;
  readonly text: string;
  readonly entities: readonly TelegramEntity[];
  readonly attachments: readonly TelegramAttachment[];
  readonly disableLinkPreview?: boolean;
  readonly silent?: boolean;
  readonly replyToMessageId?: string | null;
}
export interface TelegramRequestShape {
  readonly method: TelegramMethod;
  readonly body: Record<string, unknown>;
}

const integerOrString = (value: string): number | string => {
  const number = Number(value);
  return Number.isSafeInteger(number) && String(number) === value
    ? number
    : value;
};
const sendMethods = {
  photo: "sendPhoto",
  video: "sendVideo",
  document: "sendDocument",
} as const;

/** Map one authored message to exactly one Bot API call. */
export const buildTelegramSend = (
  input: TelegramSendInput
): TelegramRequestShape => {
  const target: Record<string, unknown> = {
    chat_id: integerOrString(input.chatId),
    ...(input.threadId ? { message_thread_id: Number(input.threadId) } : {}),
    ...(input.silent ? { disable_notification: true } : {}),
    ...(input.replyToMessageId
      ? {
          reply_parameters: {
            message_id: Number(input.replyToMessageId),
            allow_sending_without_reply: false,
          },
        }
      : {}),
  };
  const entities = input.entities.length > 0 ? [...input.entities] : undefined;
  const [first, ...rest] = input.attachments;
  if (!first) {
    return {
      method: "sendMessage",
      body: {
        ...target,
        text: input.text,
        ...(entities ? { entities } : {}),
        ...(input.disableLinkPreview
          ? { link_preview_options: { is_disabled: true } }
          : {}),
      },
    };
  }
  const caption = input.text
    ? {
        caption: input.text,
        ...(entities ? { caption_entities: entities } : {}),
      }
    : {};
  if (rest.length === 0) {
    return {
      method: sendMethods[first.kind],
      body: { ...target, [first.kind]: first.url, ...caption },
    };
  }
  return {
    method: "sendMediaGroup",
    body: {
      ...target,
      media: input.attachments.map((attachment, index) => ({
        type: attachment.kind,
        media: attachment.url,
        ...(index === 0 ? caption : {}),
      })),
    },
  };
};

export interface TelegramEditInput {
  readonly chatId: string;
  readonly messageId: string;
  readonly text: string;
  readonly entities: readonly TelegramEntity[];
  /** Media messages only accept a caption edit. */
  readonly hasMedia: boolean;
  readonly disableLinkPreview?: boolean;
}

export const buildTelegramEdit = (
  input: TelegramEditInput
): TelegramRequestShape => {
  const target = {
    chat_id: integerOrString(input.chatId),
    message_id: Number(input.messageId),
  };
  const entities = input.entities.length > 0 ? [...input.entities] : undefined;
  return input.hasMedia
    ? {
        method: "editMessageCaption",
        body: {
          ...target,
          caption: input.text,
          ...(entities ? { caption_entities: entities } : {}),
        },
      }
    : {
        method: "editMessageText",
        body: {
          ...target,
          text: input.text,
          ...(entities ? { entities } : {}),
          ...(input.disableLinkPreview
            ? { link_preview_options: { is_disabled: true } }
            : {}),
        },
      };
};

/** Message identities from a send result; `null` when the receipt is unusable. */
export const telegramMessageIds = (result: unknown): string[] | null => {
  const messages = Array.isArray(result) ? result : [result];
  const ids = messages.map((message) =>
    message &&
    typeof message === "object" &&
    Number.isSafeInteger((message as { message_id?: unknown }).message_id) &&
    Number((message as { message_id: number }).message_id) > 0
      ? String((message as { message_id: number }).message_id)
      : null
  );
  return ids.length > 0 && ids.every((id) => id !== null)
    ? (ids as string[])
    : null;
};

/** Telegram answers an edit to identical content with this definite error. */
export const isTelegramNotModified = (failure: TelegramFailure): boolean =>
  failure.status === 400 &&
  (failure.description ?? "").toLowerCase().includes("message is not modified");
