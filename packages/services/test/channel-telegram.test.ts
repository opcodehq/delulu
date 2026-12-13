import { Effect } from "effect";
import { expect, it } from "vitest";
import { makeTelegramAdapter } from "../src/channel-telegram";

const chat = { id: -1_001_234_567_890 };
const input = {
  credentials: "fixture",
  destination: {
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
