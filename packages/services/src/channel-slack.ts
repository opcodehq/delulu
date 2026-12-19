import type { FormattedChannelText } from "@delulu/core/domain/channel-message-format";
import { Effect } from "effect";
import {
  type ChannelDeliveryAdapter,
  ChannelDeliveryError,
  type ChannelMedia,
  type PreparedChannelMessage,
} from "./channel-delivery";
import { channelFilename, downloadChannelFile } from "./channel-file";

const channelId = /^[CG][A-Z0-9]{8,19}$/;
const installationId = /^[A-Z0-9]+$/;
const tokenPattern = /^xoxb-[a-zA-Z0-9-]{10,240}$/;
export const slackTimestamp = /^[1-9]\d{8,11}\.\d{6}$/;
const fileId = /^F[A-Z0-9]{8,19}$/;
const rejected = (message: string, retryAfterMs?: number) =>
  new ChannelDeliveryError({ message, outcome: "rejected", retryAfterMs });
const unknown = () =>
  new ChannelDeliveryError({
    message: "Check the Slack channel before retrying this delivery.",
    outcome: "unknown",
  });
const unavailable = () =>
  rejected(
    "Could not prepare Slack delivery. Check the installation and channel permissions."
  );
type SlackMethod =
  | "auth.test"
  | "conversations.info"
  | "chat.postMessage"
  | "chat.update"
  | "files.getUploadURLExternal"
  | "files.completeUploadExternal";
interface Result {
  ok: boolean;
  error?: string;
  team?: string;
  team_id?: string;
  bot_id?: string;
  ts?: string;
  channel?:
    | string
    | {
        id: string;
        name: string;
        is_member: boolean;
        is_archived: boolean;
        is_im?: boolean;
        is_mpim?: boolean;
        is_channel?: boolean;
        is_group?: boolean;
      };
  file_id?: string;
  upload_url?: string;
  files?: { id: string }[];
}
const definiteErrors = new Set([
  "not_in_channel",
  "channel_not_found",
  "missing_scope",
  "invalid_auth",
  "token_revoked",
  "is_archived",
  "invalid_blocks",
  "invalid_arguments",
  "restricted_action",
  "message_not_found",
  "cant_update_message",
  "no_permission",
  "msg_too_long",
  "account_inactive",
  "not_authed",
  "invalid_blocks_format",
]);
const request = (
  token: string,
  method: SlackMethod,
  params: Record<string, string> = {}
) =>
  Effect.tryPromise({
    try: async () => {
      if (!tokenPattern.test(token)) {
        throw rejected("Use a Slack bot token from an installed app.");
      }
      const read = method === "conversations.info";
      const body = new URLSearchParams(params);
      const response = await fetch(
        "https://slack.com/api/" + method + (read ? "?" + body.toString() : ""),
        {
          method: read ? "GET" : "POST",
          headers: { authorization: "Bearer " + token },
          body: read ? undefined : body,
          redirect: "manual",
          signal: AbortSignal.timeout(20_000),
        }
      );
      if (response.status === 429) {
        const delay = Number(response.headers.get("retry-after"));
        throw rejected(
          "Slack rate limit reached.",
          Number.isFinite(delay) && delay > 0
            ? Math.ceil(delay * 1000)
            : undefined
        );
      }
      if (!response.ok) {
        throw new Error("Slack HTTP error");
      }
      const data = (await response.json()) as Result;
      if (data?.ok !== true || data.error !== undefined) {
        if (
          data?.ok === false &&
          data.error &&
          definiteErrors.has(data.error) &&
          data.ts === undefined &&
          data.files === undefined
        ) {
          throw rejected("Slack rejected the request (" + data.error + ").");
        }
        throw new Error("Unconfirmed response");
      }
      return data;
    },
    catch: (error) =>
      error instanceof ChannelDeliveryError
        ? error
        : method === "chat.postMessage" ||
            method === "chat.update" ||
            method === "files.completeUploadExternal"
          ? unknown()
          : unavailable(),
  });

export const verifySlackBot = (token: string) =>
  Effect.gen(function* () {
    const result = yield* request(token, "auth.test");
    if (
      typeof result.team_id !== "string" ||
      !installationId.test(result.team_id) ||
      typeof result.bot_id !== "string" ||
      !installationId.test(result.bot_id) ||
      typeof result.team !== "string" ||
      !result.team.trim()
    ) {
      return yield* unavailable();
    }
    return {
      accountId: result.team_id + "/" + result.bot_id,
      name: result.team,
    };
  });
export const verifySlackChannel = (
  token: string,
  id: string,
  accountId: string,
  thread?: number
) =>
  Effect.gen(function* () {
    if (!channelId.test(id) || thread !== undefined) {
      return yield* rejected("Enter a Slack channel ID.");
    }
    const bot = yield* verifySlackBot(token);
    if (bot.accountId !== accountId) {
      return yield* rejected(
        "Slack installation changed. Reconnect the selected workspace and bot."
      );
    }
    const { channel } = yield* request(token, "conversations.info", {
      channel: id,
    });
    if (
      !channel ||
      typeof channel === "string" ||
      channel.id !== id ||
      typeof channel.name !== "string" ||
      !channel.name.trim() ||
      channel.is_member !== true ||
      channel.is_archived !== false ||
      channel.is_im ||
      channel.is_mpim ||
      !(channel.is_channel === true || channel.is_group === true)
    ) {
      return yield* rejected("Invite the Slack app to an active channel.");
    }
    return {
      kind: "channel" as const,
      remoteChatId: id,
      remoteThreadId: null,
      title: "#" + channel.name,
      canEdit: true,
    };
  });

function richText({ text, spans }: FormattedChannelText) {
  // Emit literal text and links only. Never turn authored text into user or channel mentions.
  const boundaries = new Set([0, text.length]);
  for (const s of spans) {
    boundaries.add(s.offset);
    boundaries.add(s.offset + s.length);
  }
  const offsets = [...boundaries].sort((a, b) => a - b);
  const elements: unknown[] = [];
  let section: unknown[] = [];
  const flush = () => {
    if (section.length) {
      elements.push({ type: "rich_text_section", elements: section });
      section = [];
    }
  };
  for (let i = 1; i < offsets.length; i++) {
    const start = offsets[i - 1]!;
    const value = text.slice(start, offsets[i]);
    const active = spans.filter(
      (s) => s.offset <= start && start < s.offset + s.length
    );
    if (active.some((s) => s.type === "pre")) {
      flush();
      elements.push({
        type: "rich_text_preformatted",
        elements: [{ type: "text", text: value }],
      });
      continue;
    }
    const link = active.find((s) => s.type === "link");
    const style: Record<string, boolean> = {};
    for (const s of active) {
      if (s.type !== "link" && s.type !== "pre") {
        style[s.type === "strikethrough" ? "strike" : s.type] = true;
      }
    }
    section.push({
      ...(link ? { type: "link", url: link.url } : { type: "text" }),
      text: value,
      ...(Object.keys(style).length ? { style } : {}),
    });
  }
  flush();
  return JSON.stringify([{ type: "rich_text", elements }]);
}

function validate(message: PreparedChannelMessage) {
  const errors: string[] = [];
  if (!(message.formatted.text.trim() || message.media.length)) {
    errors.push("Add Slack message text or a file.");
  }
  if (
    message.formatted.text.length > 4000 ||
    message.formatted.spans.length > 100
  ) {
    errors.push("Use up to 4000 Slack characters and 100 formatting spans.");
  }
  if (
    message.media.some(
      (m) => !Number.isSafeInteger(m.sizeBytes) || m.sizeBytes <= 0
    ) ||
    message.media.reduce((n, m) => n + m.sizeBytes, 0) > 10 * 1024 * 1024
  ) {
    errors.push("Attach at most 10 MiB of Slack files.");
  }
  return errors;
}

const upload = (
  token: string,
  item: ChannelMedia,
  index: number,
  issued: Set<string>,
  beforeWrite: Send["beforeWrite"]
) =>
  Effect.gen(function* () {
    const file = yield* Effect.tryPromise({
      try: () => downloadChannelFile(item),
      catch: unavailable,
    });
    const filename = channelFilename(file, index);
    const ticket = yield* request(token, "files.getUploadURLExternal", {
      filename,
      length: String(file.size),
    });
    const id = ticket.file_id;
    const url = ticket.upload_url;
    if (
      !(
        typeof id === "string" &&
        fileId.test(id) &&
        !issued.has(id) &&
        typeof url === "string" &&
        url.startsWith("https://files.slack.com/upload/")
      )
    ) {
      return yield* unavailable();
    }
    issued.add(id);
    yield* beforeWrite;
    const response = yield* Effect.tryPromise({
      try: () =>
        fetch(url, {
          method: "POST",
          body: file,
          headers: { "content-type": "application/octet-stream" },
          redirect: "manual",
          signal: AbortSignal.timeout(30_000),
        }),
      catch: unavailable,
    });
    if (!response.ok) {
      return yield* unavailable();
    }
    return { id, title: filename };
  });

type Send = Parameters<ChannelDeliveryAdapter["send"]>[0];
const write = (input: Send, editId?: string) =>
  Effect.gen(function* () {
    const {
      credentials: token,
      destination,
      message,
      options,
      replyToRemoteId,
    } = input;
    const channel = destination.remoteChatId;
    const issues = validate(message);
    if (issues.length) {
      return yield* rejected(issues.join(" "));
    }
    if (options.silent) {
      return yield* rejected("Slack does not support silent delivery.");
    }
    if (replyToRemoteId && !slackTimestamp.test(replyToRemoteId)) {
      return yield* rejected("Choose a Slack parent message with a timestamp.");
    }
    yield* verifySlackChannel(token, channel, destination.accountId);
    const thread: Record<string, string> = replyToRemoteId
      ? { thread_ts: replyToRemoteId }
      : {};
    const blocks = richText(message.formatted);
    if (message.media.length) {
      if (editId) {
        return yield* rejected("Slack file messages cannot be edited.");
      }
      const issued = new Set<string>();
      const files = yield* Effect.forEach(
        message.media,
        (m, i) => upload(token, m, i, issued, input.beforeWrite),
        { concurrency: 1 }
      );
      // Private uploads may outlast membership. Check again at the share boundary.
      yield* verifySlackChannel(token, channel, destination.accountId);
      yield* input.beforeWrite;
      const result = yield* request(token, "files.completeUploadExternal", {
        channel_id: channel,
        files: JSON.stringify(files),
        ...thread,
        ...(message.formatted.text ? { blocks } : {}),
      });
      if (
        !Array.isArray(result.files) ||
        result.files.length !== files.length ||
        files.some((f, i) => result.files?.[i]?.id !== f.id)
      ) {
        return yield* unknown();
      }
      return { remoteMessageIds: files.map((f) => f.id), remoteUrl: null };
    }
    const text = message.formatted.text
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;");
    yield* input.beforeWrite;
    const result = yield* request(
      token,
      editId ? "chat.update" : "chat.postMessage",
      {
        channel,
        text,
        blocks,
        parse: "none",
        link_names: "false",
        ...(editId
          ? { ts: editId }
          : {
              ...thread,
              unfurl_links: String(!options.disableLinkPreview),
              unfurl_media: String(!options.disableLinkPreview),
            }),
      }
    );
    if (
      result.channel !== channel ||
      typeof result.ts !== "string" ||
      !slackTimestamp.test(result.ts) ||
      (editId && result.ts !== editId)
    ) {
      return yield* unknown();
    }
    return { remoteMessageIds: [result.ts], remoteUrl: null };
  });
export const slackAdapter: ChannelDeliveryAdapter = {
  validateSend: (message, options) => [
    ...validate(message),
    ...(options?.silent ? ["Slack does not support silent delivery."] : []),
  ],
  validateEdit: (sent, next, destination) =>
    !destination.canEdit || sent.media.length || next.media.length
      ? ["Slack edits require text-only messages."]
      : validate(next),
  send: (input) => write(input),
  edit: (input) => {
    const id = input.remoteMessageIds[0];
    return id && slackTimestamp.test(id)
      ? write({ ...input, replyToRemoteId: null }, id).pipe(Effect.asVoid)
      : Effect.fail(rejected("Invalid Slack message timestamp."));
  },
};
