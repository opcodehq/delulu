import type { FormattedChannelText } from "@delulu/core/domain/channel-message-format";
import { Effect } from "effect";
import {
  type ChannelDeliveryAdapter,
  ChannelDeliveryError,
  type ChannelMedia,
  type PreparedChannelMessage,
} from "./channel-delivery";

const endpoint =
  /^https:\/\/discord\.com\/api\/(?:v10\/)?webhooks\/([1-9]\d{16,19})\/[A-Za-z0-9_-]{32,200}$/;
const snowflake = /^[1-9]\d{16,19}$/;
const markdownSpecial = /[\\`*_~|[\]<>#]/g;
const suppressEmbeds = 4;
const suppressNotifications = 4096;
const safeExtension = /[^a-z0-9]/gi;
const maxBytes = 10 * 1024 * 1024;
const rejected = (message: string, retryAfterMs?: number) =>
  new ChannelDeliveryError({ message, outcome: "rejected", retryAfterMs });
const unknown = () =>
  new ChannelDeliveryError({
    message: "Check Discord before retrying this delivery.",
    outcome: "unknown",
  });

export const verifyDiscordWebhook = (url: string) =>
  Effect.tryPromise({
    try: async () => {
      const id = endpoint.exec(url)?.[1];
      if (!id) {
        throw rejected("Enter an incoming Discord webhook URL.");
      }
      const response = await fetch(url, {
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) {
        throw rejected("Discord could not verify this webhook.");
      }
      const hook = (await response.json()) as {
        id: string;
        channel_id: string;
        guild_id: string;
        type: number;
        name: string | null;
      };
      if (
        hook.type !== 1 ||
        hook.id !== id ||
        typeof hook.channel_id !== "string" ||
        typeof hook.guild_id !== "string" ||
        !snowflake.test(hook.channel_id) ||
        !snowflake.test(hook.guild_id)
      ) {
        throw rejected("Use an incoming webhook for a Discord server channel.");
      }
      return {
        accountId: id,
        name: hook.name || "Discord webhook",
        channel: hook.channel_id,
        guild: hook.guild_id,
      };
    },
    catch: (cause) =>
      cause instanceof ChannelDeliveryError
        ? cause
        : rejected(
            "Could not verify the incoming Discord webhook. Check its URL and permissions."
          ),
  });

function render({ text, spans }: FormattedChannelText) {
  const start = new Map<number, string>();
  const end = new Map<number, string>();
  const code = new Set<number>();
  for (const span of spans) {
    const at = span.offset + span.length;
    const opening =
      span.type === "pre"
        ? "```" + (span.language ?? "") + "\n"
        : {
            bold: "**",
            italic: "*",
            strikethrough: "~~",
            code: "`",
            link: "[",
          }[span.type];
    const closing =
      span.type === "pre"
        ? "\n```"
        : span.type === "link"
          ? "](" + new URL(span.url).href.replaceAll(")", "%29") + ")"
          : opening;
    start.set(span.offset, (start.get(span.offset) ?? "") + opening);
    end.set(at, closing + (end.get(at) ?? ""));
    if (span.type === "pre" || span.type === "code") {
      for (let i = span.offset; i < at; i++) {
        code.add(i);
      }
    }
  }
  let result = "";
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    result +=
      (end.get(i) ?? "") +
      (start.get(i) ?? "") +
      (code.has(i) ? char : char.replace(markdownSpecial, "\\$&"));
  }
  return result + (end.get(text.length) ?? "");
}

function validate(message: PreparedChannelMessage) {
  const errors: string[] = [];
  if (message.replyToMessageId) {
    errors.push("Discord webhooks cannot reply to a message.");
  }
  const text = render(message.formatted);
  if (text.length > 2000) {
    errors.push("Discord accepts up to 2000 characters including formatting.");
  }
  if (!(text.trim() || message.media.length)) {
    errors.push("Add text or a file for Discord.");
  }
  if (
    message.media.length > 10 ||
    message.media.some(
      (m) => !Number.isSafeInteger(m.sizeBytes) || m.sizeBytes <= 0
    ) ||
    message.media.reduce((n, m) => n + m.sizeBytes, 0) > maxBytes
  ) {
    errors.push("Attach up to ten Discord files totaling at most 10 MiB.");
  }
  return errors;
}

// Bound even a misreported source response before building the multipart request.
async function download(media: ChannelMedia) {
  const response = await fetch(media.url, {
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  });
  if (!(response.ok && response.body)) {
    throw new Error("Missing media");
  }
  const reader = response.body.getReader();
  const bytes = new Uint8Array(media.sizeBytes);
  let offset = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) {
        break;
      }
      bytes.set(chunk.value, offset);
      offset += chunk.value.length;
    }
  } finally {
    await reader.cancel();
  }
  if (offset !== bytes.length) {
    throw new Error("Media size changed");
  }
  return new Blob([bytes], {
    type: media.mimeType ?? "application/octet-stream",
  });
}

function matchesAttachments(
  value: unknown,
  media: PreparedChannelMessage["media"]
) {
  if (value === undefined) {
    return media.length === 0;
  }
  if (!Array.isArray(value) || value.length !== media.length) {
    return false;
  }
  const ids = new Set<string>();
  return value.every((file, index) => {
    if (
      typeof file?.id !== "string" ||
      !snowflake.test(file.id) ||
      ids.has(file.id) ||
      file.size !== media[index]?.sizeBytes
    ) {
      return false;
    }
    ids.add(file.id);
    return true;
  });
}

type Send = Parameters<ChannelDeliveryAdapter["send"]>[0];
const write = (input: Omit<Send, "replyToRemoteId">, editId?: string) =>
  Effect.gen(function* () {
    const { credentials, destination, message, options } = input;
    const issues = validate(message);
    if (issues.length) {
      return yield* rejected(issues.join(" "));
    }
    const payload = JSON.stringify({
      content: render(message.formatted),
      allowed_mentions: { parse: [] },
      flags:
        (options.disableLinkPreview ? suppressEmbeds : 0) +
        (!editId && options.silent ? suppressNotifications : 0),
    });
    const files =
      !editId && message.media.length
        ? yield* Effect.tryPromise({
            try: async () => {
              const form = new FormData();
              form.set("payload_json", payload);
              for (const [i, m] of message.media.entries()) {
                const file = await download(m);
                const ext =
                  file.type
                    .split("/")[1]
                    ?.split("+")[0]
                    ?.replaceAll(safeExtension, "") || "bin";
                form.set(
                  "files[" + i + "]",
                  file,
                  "attachment-" + (i + 1) + "." + ext
                );
              }
              return form;
            },
            catch: () => rejected("Discord attachment unavailable or changed."),
          })
        : undefined;
    const hook = yield* verifyDiscordWebhook(credentials);
    if (
      hook.channel !== destination.remoteChatId ||
      destination.remoteThreadId !== null
    ) {
      return yield* rejected(
        "Discord webhook destination changed. Reconnect the channel."
      );
    }
    yield* input.beforeWrite;
    const response = yield* Effect.tryPromise({
      try: () =>
        fetch(credentials + (editId ? "/messages/" + editId : "?wait=true"), {
          method: editId ? "PATCH" : "POST",
          redirect: "error",
          signal: AbortSignal.timeout(30_000),
          headers: files ? undefined : { "content-type": "application/json" },
          body: files ?? payload,
        }),
      catch: unknown,
    });
    if (
      response.status >= 400 &&
      response.status < 500 &&
      response.status !== 408
    ) {
      const delay = Number(response.headers.get("retry-after"));
      return yield* rejected(
        "Discord rejected the message (" + response.status + ").",
        response.status === 429 && Number.isFinite(delay) && delay > 0
          ? Math.ceil(delay * 1000)
          : undefined
      );
    }
    if (!response.ok) {
      return yield* unknown();
    }
    const receipt = yield* Effect.tryPromise({
      try: async () =>
        (await response.json()) as {
          id: string;
          channel_id: string;
          webhook_id: string;
          attachments?: unknown;
        },
      catch: unknown,
    });
    if (
      !receipt ||
      typeof receipt.id !== "string" ||
      !snowflake.test(receipt.id) ||
      receipt.channel_id !== hook.channel ||
      receipt.webhook_id !== hook.accountId ||
      !matchesAttachments(receipt.attachments, message.media) ||
      (editId && receipt.id !== editId)
    ) {
      return yield* unknown();
    }
    return {
      remoteMessageIds: [receipt.id],
      remoteUrl: [
        "https://discord.com/channels",
        hook.guild,
        hook.channel,
        receipt.id,
      ].join("/"),
    };
  });

export const discordAdapter: ChannelDeliveryAdapter = {
  validateSend: validate,
  validateEdit: (sent, next, destination) => {
    const issues = validate(next);
    if (
      !destination.canEdit ||
      sent.media.length !== next.media.length ||
      sent.media.some((item, i) => item.id !== next.media[i]?.id)
    ) {
      issues.push(
        "Discord edits require the original webhook and unchanged attachments."
      );
    }
    return issues;
  },
  send: (input) => write(input),
  edit: (input) => {
    const id = input.remoteMessageIds[0];
    return id && snowflake.test(id) && input.remoteMessageIds.length === 1
      ? write(input, id).pipe(Effect.asVoid)
      : Effect.fail(rejected("Invalid Discord message ID."));
  },
};
