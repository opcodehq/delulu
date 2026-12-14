import { Effect } from "effect";
import { expect, it, vi } from "vitest";
import { ChannelDeliveryError } from "../src/channel-delivery";
import {
  makeTelegramAdapter,
  verifyTelegramDestination,
} from "../src/channel-telegram";

const chat = { id: -1_001_234_567_890 };
const input = {
  beforeWrite: Effect.void,
  credentials: "fixture",
  destination: {
    accountId: "987654",
    kind: "topic" as const,
    remoteChatId: String(chat.id),
    remoteThreadId: "18",
    canEdit: true,
  },
  message: {
    formatted: { text: "Launch", spans: [] },
    media: [],
    replyToMessageId: null,
  },
  options: { silent: false, disableLinkPreview: false },
  replyToRemoteId: null,
};
const receipt = { chat, message_thread_id: 18, message_id: 41 };
const photo = {
  id: "photo",
  url: "https://example.test/photo",
  mediaType: "IMAGE",
  mimeType: "image/jpeg",
  sizeBytes: 100,
};
const album = {
  ...input,
  message: { ...input.message, media: [photo, { ...photo, id: "second" }] },
};
const item = { ...receipt, media_group_id: "group" };
const adapter = (value: unknown) =>
  makeTelegramAdapter({ request: () => Effect.succeed(value) });

it.each([
  { message_id: 41 },
  { ...receipt, chat: { id: 12 } },
  { ...receipt, message_thread_id: 17 },
  { ...receipt, message_thread_id: undefined },
  [receipt],
])("leaves a mismatched send receipt unresolved %#", async (value) => {
  await expect(
    Effect.runPromise(adapter(value).send(input))
  ).rejects.toMatchObject({ outcome: "unknown" });
});
it.each([
  { result: [item] },
  { result: [item, item] },
  { result: [item, { ...item, message_id: 42, chat: { id: 12 } }] },
  { result: [item, { ...item, message_id: 42, media_group_id: "another" }] },
])("does not confirm a partial or mixed album %#", async ({ result }) => {
  await expect(
    Effect.runPromise(adapter(result).send(album))
  ).rejects.toMatchObject({ outcome: "unknown" });
});
it("accepts only the complete ordered album", async () => {
  const result = await Effect.runPromise(
    adapter([item, { ...item, message_id: 42 }]).send(album)
  );
  expect(result.remoteMessageIds).toEqual(["41", "42"]);
});
it.each([
  true,
  {},
  { ...receipt, message_id: 42 },
  { ...receipt, chat: { id: -100_999 } },
])("does not confirm an edit without its original chat and message %#", async (value) => {
  await expect(
    Effect.runPromise(
      adapter(value).edit({ ...input, remoteMessageIds: ["41"] })
    )
  ).rejects.toMatchObject({ outcome: "unknown" });
});

const botUser = { id: 123, is_bot: true };
const member = {
  user: botUser,
  status: "restricted",
  is_member: true,
  can_send_messages: true,
  can_send_photos: true,
  can_send_videos: true,
};
const group = {
  id: -100_123,
  type: "supergroup",
  username: "launch",
  is_forum: true,
};
const verify = (
  chatReply: unknown,
  memberReply: unknown,
  chatId = "@launch",
  media: readonly (typeof photo)[] = []
) =>
  Effect.runPromise(
    verifyTelegramDestination(
      {
        request: (_, call) =>
          Effect.succeed(
            call.method === "getMe"
              ? { ...botUser, username: "launch_bot" }
              : call.method === "getChat"
                ? chatReply
                : memberReply
          ),
      },
      { token: "fixture", botId: "123", chatId, threadId: 18, media }
    )
  );
it.each([
  [group, { ...member, is_member: false }],
  [group, { ...member, user: { ...botUser, id: 456 } }],
  [group, { ...member, user: { ...botUser, is_bot: false } }],
  [group, { ...member, status: "member" }],
  [{ ...group, username: "other" }, member],
  [{ ...group, id: Number.MIN_SAFE_INTEGER - 1 }, member],
])("does not accept unverifiable bot membership or a different chat (%#)", async (chatReply, memberReply) => {
  await expect(verify(chatReply, memberReply)).rejects.toBeDefined();
});
it("matches numeric IDs exactly and accepts active aliases case-insensitively", async () => {
  await expect(verify(group, member, "-100124")).rejects.toBeDefined();
  await expect(
    verify(
      { ...group, active_usernames: ["LaunchNews"] },
      member,
      "@launchnews"
    )
  ).resolves.toMatchObject({ remoteChatId: "-100123", remoteThreadId: "18" });
});
it("checks the actual permissions of every album item", async () => {
  const media = [
    { ...photo, mediaType: "image" },
    { ...photo, mediaType: "video", mimeType: "video/mp4" },
  ];
  await expect(
    verify(group, { ...member, can_send_videos: false }, "@launch", media)
  ).rejects.toBeDefined();
  await expect(verify(group, member, "@launch", media)).resolves.toMatchObject({
    kind: "topic",
  });
});

it("stops an edit when the delivery loses authorization before writing", async () => {
  const request = vi.fn(() => Effect.succeed(receipt));
  const provider = makeTelegramAdapter({ request });
  const error = new ChannelDeliveryError({
    outcome: "rejected",
    message: "Access revoked",
  });
  const result = await Effect.runPromise(
    provider
      .edit({
        ...input,
        remoteMessageIds: ["41"],
        beforeWrite: Effect.fail(error),
      })
      .pipe(Effect.flip)
  );
  expect(result).toBe(error);
  expect(request).toHaveBeenCalledTimes(0);
});
