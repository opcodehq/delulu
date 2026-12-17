import { parseChannelMarkdown } from "@delulu/core/domain/channel-message-format";
import { Effect } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { ChannelDeliveryError } from "../src/channel-delivery";
import { discordAdapter, verifyDiscordWebhook } from "../src/channel-discord";

const id = "123456789012345678";
const channel = "234567890123456789";
const guild = "345678901234567890";
const remote = "456789012345678901";
const credentials =
  "https://discord.com/api/webhooks/" +
  id +
  "/test_fixture_token_12345678901234567890";
const hook = () =>
  Response.json({
    type: 1,
    id,
    channel_id: channel,
    guild_id: guild,
    name: "Announcements",
  });
const receipt = () =>
  Response.json({ id: remote, channel_id: channel, webhook_id: id });
const input = {
  beforeWrite: Effect.void,
  credentials,
  destination: {
    accountId: id,
    kind: "channel" as const,
    remoteChatId: channel,
    remoteThreadId: null,
    canEdit: true,
  },
  message: {
    formatted: parseChannelMarkdown(
      "**Launch** @everyone [details](https://example.com/info)"
    ),
    media: [],
    replyToMessageId: null,
  },
  options: { silent: true, disableLinkPreview: true },
  replyToRemoteId: null,
};
afterEach(() => vi.unstubAllGlobals());
it("sends once, suppresses mentions on send and edit and binds a confirmed message ID", async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(hook())
    .mockResolvedValueOnce(receipt())
    .mockResolvedValueOnce(hook())
    .mockResolvedValueOnce(receipt());
  vi.stubGlobal("fetch", fetcher);
  const result = await Effect.runPromise(discordAdapter.send(input));
  expect(result).toEqual({
    remoteMessageIds: [remote],
    remoteUrl: `https://discord.com/channels/${guild}/${channel}/${remote}`,
  });
  await Effect.runPromise(
    discordAdapter.edit({ ...input, remoteMessageIds: result.remoteMessageIds })
  );
  expect(fetcher.mock.calls[1][0]).toBe(credentials + "?wait=true");
  expect(fetcher.mock.calls[3][0]).toBe(credentials + "/messages/" + remote);
  for (const n of [1, 3]) {
    expect(JSON.parse(fetcher.mock.calls[n][1].body)).toEqual({
      allowed_mentions: { parse: [] },
      content: "**Launch** @everyone [details](https://example.com/info)",
      flags: n === 1 ? 4100 : 4,
    });
  }
});
it("refuses a moved webhook and never fetches an untrusted webhook host", async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(hook());
  vi.stubGlobal("fetch", fetcher);
  await expect(
    Effect.runPromise(
      verifyDiscordWebhook(credentials.replace("discord.com", "example.com"))
    )
  ).rejects.toMatchObject({ outcome: "rejected" });
  await expect(
    Effect.runPromise(
      discordAdapter.send({
        ...input,
        destination: { ...input.destination, remoteChatId: guild },
      })
    )
  ).rejects.toMatchObject({ outcome: "rejected" });
  expect(fetcher).toHaveBeenCalledOnce();
});
it.each([
  204, 429, 500,
])("classifies HTTP %i without retrying the write", async (status) => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(hook())
    .mockResolvedValueOnce(
      new Response(null, { status, headers: { "retry-after": "2" } })
    );
  vi.stubGlobal("fetch", fetcher);
  await expect(
    Effect.runPromise(discordAdapter.send(input))
  ).rejects.toMatchObject(
    status === 429
      ? { outcome: "rejected", retryAfterMs: 2000 }
      : { outcome: "unknown" }
  );
  expect(fetcher).toHaveBeenCalledTimes(2);
});
it("requires an exact attachment size and sends files in one multipart write", async () => {
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === credentials) {
      return hook();
    }
    if (url === "https://media.example/photo") {
      return new Response("data");
    }
    expect(init?.body).toBeInstanceOf(FormData);
    const file = (init?.body as FormData).get("files[0]") as Blob;
    expect(await file.text()).toBe("data");
    return Response.json({
      id: remote,
      channel_id: channel,
      webhook_id: id,
      attachments: [{ id: "567890123456789012", size: 4 }],
    });
  });
  vi.stubGlobal("fetch", fetcher);
  const upload = (sizeBytes: number) =>
    Effect.runPromise(
      discordAdapter.send({
        ...input,
        message: {
          ...input.message,
          media: [
            {
              id: "image",
              url: "https://media.example/photo",
              mediaType: "IMAGE",
              mimeType: "image/png",
              sizeBytes,
            },
          ],
        },
      })
    );
  await expect(upload(2)).rejects.toMatchObject({ outcome: "rejected" });
  await upload(4);
  expect(
    fetcher.mock.calls.filter(([url]) => url.endsWith("?wait=true"))
  ).toHaveLength(1);
});

it.each([
  { attachments: undefined },
  { attachments: [] },
  { attachments: [{ id: remote, size: 4 }] },
  {
    attachments: [
      { id: remote, size: 4 },
      { id: remote, size: 4 },
    ],
  },
  {
    attachments: [
      { id: remote, size: 4 },
      { id: guild, size: 9 },
    ],
  },
])("requires matching attachments on a Discord file send and edit %#", async ({
  attachments,
}) => {
  const fetcher = vi.fn(async (url: string) => {
    if (url === credentials) {
      return hook();
    }
    if (url.startsWith("https://media.example/")) {
      return new Response("data");
    }
    return Response.json({
      id: remote,
      channel_id: channel,
      webhook_id: id,
      attachments,
    });
  });
  vi.stubGlobal("fetch", fetcher);
  const message = {
    ...input.message,
    media: ["first", "second"].map((key) => ({
      id: key,
      url: "https://media.example/" + key,
      mediaType: "IMAGE",
      mimeType: "image/png",
      sizeBytes: 4,
    })),
  };
  await expect(
    Effect.runPromise(discordAdapter.send({ ...input, message }))
  ).rejects.toMatchObject({ outcome: "unknown" });
  await expect(
    Effect.runPromise(
      discordAdapter.edit({ ...input, message, remoteMessageIds: [remote] })
    )
  ).rejects.toMatchObject({ outcome: "unknown" });
  expect(
    fetcher.mock.calls.filter(([url]) => url.endsWith("?wait=true"))
  ).toHaveLength(1);
});

it("stops an edit when the delivery loses authorization before writing", async () => {
  const request = vi.fn().mockResolvedValueOnce(hook());
  vi.stubGlobal("fetch", request);
  const provider = discordAdapter;
  const error = new ChannelDeliveryError({
    outcome: "rejected",
    message: "Access revoked",
  });
  const result = await Effect.runPromise(
    provider
      .edit({
        ...input,
        remoteMessageIds: [remote],
        beforeWrite: Effect.fail(error),
      })
      .pipe(Effect.flip)
  );
  expect(result).toBe(error);
  expect(request).toHaveBeenCalledTimes(1);
});

it("refuses another webhook in the same channel", async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(hook())
    .mockResolvedValueOnce(receipt());
  vi.stubGlobal("fetch", fetcher);
  await expect(
    Effect.runPromise(
      discordAdapter.send({
        ...input,
        destination: { ...input.destination, accountId: guild },
      })
    )
  ).rejects.toMatchObject({ outcome: "rejected" });
  expect(fetcher).toHaveBeenCalledOnce();
});
