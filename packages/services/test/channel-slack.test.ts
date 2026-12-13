import { parseChannelMarkdown } from "@delulu/core/domain/channel-message-format";
import { Effect } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { ChannelDeliveryError } from "../src/channel-delivery";
import {
  slackAdapter,
  verifySlackBot,
  verifySlackChannel,
} from "../src/channel-slack";

const channel = "C1234567890";
const ts = "1777777777.123456";
const credentials = "xoxb-local-slack-fixture";
const info = (member = true) =>
  Response.json({
    ok: true,
    channel: {
      id: channel,
      name: "release",
      is_channel: true,
      is_member: member,
      is_archived: false,
    },
  });
const input = {
  beforeWrite: Effect.void,
  credentials,
  destination: {
    kind: "channel" as const,
    remoteChatId: channel,
    remoteThreadId: null,
    canEdit: true,
  },
  message: {
    formatted: parseChannelMarkdown(
      "**Release** <@U123> [details](https://example.com/)"
    ),
    media: [],
    replyToMessageId: null,
  },
  options: { disableLinkPreview: true },
  replyToRemoteId: null,
};
afterEach(() => vi.unstubAllGlobals());
it("binds the credential to a Slack workspace and rejects direct or inaccessible channels", async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ ok: true, team_id: "T123", bot_id: "B123", team: "Team" })
    )
    .mockResolvedValueOnce(info(false));
  vi.stubGlobal("fetch", fetcher);
  expect(await Effect.runPromise(verifySlackBot(credentials))).toEqual({
    accountId: "T123/B123",
    name: "Team",
  });
  for (const id of ["D1234567890", channel]) {
    await expect(
      Effect.runPromise(verifySlackChannel(credentials, id))
    ).rejects.toMatchObject({ outcome: "rejected" });
  }
  expect(fetcher).toHaveBeenCalledTimes(2);
});
it("uses literal rich text, a thread timestamp and explicit unfurl controls then edits the confirmed message", async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(info())
    .mockResolvedValueOnce(Response.json({ ok: true, ts, channel }))
    .mockResolvedValueOnce(info())
    .mockResolvedValueOnce(Response.json({ ok: true, ts, channel }));
  vi.stubGlobal("fetch", fetcher);
  const result = await Effect.runPromise(
    slackAdapter.send({ ...input, replyToRemoteId: "1666666666.000001" })
  );
  expect(result.remoteMessageIds).toEqual([ts]);
  const form = fetcher.mock.calls[1][1].body as URLSearchParams;
  expect(form.get("thread_ts")).toBe("1666666666.000001");
  expect(form.get("unfurl_links")).toBe("false");
  expect(form.get("text")).toContain("&lt;@U123&gt;");
  expect(JSON.parse(form.get("blocks")!)[0].elements[0].elements).toEqual([
    { type: "text", text: "Release", style: { bold: true } },
    { type: "text", text: " <@U123> " },
    { type: "link", url: "https://example.com/", text: "details" },
  ]);
  await Effect.runPromise(
    slackAdapter.edit({ ...input, remoteMessageIds: [ts] })
  );
  expect(fetcher.mock.calls[3][0]).toBe("https://slack.com/api/chat.update");
  expect(fetcher.mock.calls[3][1].body.get("ts")).toBe(ts);
});
it("shares files only on completion and excludes authorization from the upload URL", async () => {
  const id = "F0123456789";
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(info())
    .mockResolvedValueOnce(new Response("data"))
    .mockResolvedValueOnce(
      Response.json({
        ok: true,
        file_id: id,
        upload_url: "https://files.slack.com/upload/v1/mock",
      })
    )
    .mockResolvedValueOnce(new Response("ok"))
    .mockResolvedValueOnce(info())
    .mockResolvedValueOnce(Response.json({ ok: true, files: [{ id }] }));
  vi.stubGlobal("fetch", fetcher);
  const result = await Effect.runPromise(
    slackAdapter.send({
      ...input,
      message: {
        ...input.message,
        media: [
          {
            id: "image",
            url: "https://media.test/file",
            mediaType: "IMAGE",
            sizeBytes: 4,
            mimeType: "image/png",
          },
        ],
      },
    })
  );
  expect(result.remoteMessageIds).toEqual([id]);
  expect(fetcher.mock.calls[3][1].headers.authorization).toBeUndefined();
  expect(fetcher.mock.calls[5][0]).toBe(
    "https://slack.com/api/files.completeUploadExternal"
  );
  expect(fetcher.mock.calls[5][1].body.get("channel_id")).toBe(channel);
});
it.each([
  [{ ok: false, error: "not_in_channel" }, "rejected"],
  [{ ok: false, error: "internal_error" }, "unknown"],
  [{ ok: true, channel: "C0000000000", ts }, "unknown"],
  [{ ok: true, channel }, "unknown"],
] as const)("classifies Slack responses without repeating a send %j", async (response, outcome) => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(info())
    .mockResolvedValueOnce(Response.json(response));
  vi.stubGlobal("fetch", fetcher);
  await expect(
    Effect.runPromise(slackAdapter.send(input))
  ).rejects.toMatchObject({ outcome });
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it.each([
  "revoked membership",
  "duplicate file ID",
  "disconnect before upload",
  "disconnect before share",
])("never shares an upload after %s", async (reason) => {
  const file = {
    id: "image",
    url: "https://media.test/file",
    mediaType: "IMAGE",
    sizeBytes: 4,
    mimeType: "image/png",
  };
  const uploadUrl = "https://files.slack.com/upload/v1/mock";
  let reads = 0;
  const fetcher = vi.fn(async (url: string) => {
    if (url.includes("/conversations.info?")) {
      return info(++reads === 1 || reason !== "revoked membership");
    }
    if (url === file.url) {
      return new Response("data");
    }
    if (url.endsWith("files.getUploadURLExternal")) {
      return Response.json({
        ok: true,
        file_id: "F0123456789",
        upload_url: uploadUrl,
      });
    }
    if (url === uploadUrl) {
      return new Response("ok");
    }
    throw new Error("No share should be attempted");
  });
  vi.stubGlobal("fetch", fetcher);
  const media =
    reason === "duplicate file ID" ? [file, { ...file, id: "other" }] : [file];
  await expect(
    Effect.runPromise(
      slackAdapter.send({
        ...input,
        beforeWrite: Effect.suspend(() => {
          const revoked =
            (reason === "disconnect before upload" &&
              fetcher.mock.calls.some(([url]) =>
                url.endsWith("files.getUploadURLExternal")
              )) ||
            (reason === "disconnect before share" && reads === 2);
          return revoked
            ? Effect.fail(
                new ChannelDeliveryError({
                  outcome: "rejected",
                  message: "Disconnected",
                })
              )
            : Effect.void;
        }),
        message: { ...input.message, media },
      })
    )
  ).rejects.toMatchObject({ outcome: "rejected" });
  expect(
    fetcher.mock.calls.some(([url]) =>
      url.endsWith("files.completeUploadExternal")
    )
  ).toBe(false);
  expect(fetcher.mock.calls.filter(([url]) => url === uploadUrl)).toHaveLength(
    reason === "disconnect before upload" ? 0 : 1
  );
});

it("rechecks local authorization after membership lookup for Slack edits", async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(info());
  vi.stubGlobal("fetch", fetcher);
  const error = new ChannelDeliveryError({
    outcome: "rejected",
    message: "Disconnected",
  });
  const result = await Effect.runPromise(
    slackAdapter
      .edit({
        ...input,
        remoteMessageIds: [ts],
        beforeWrite: Effect.fail(error),
      })
      .pipe(Effect.flip)
  );
  expect(result).toBe(error);
  expect(fetcher).toHaveBeenCalledTimes(1);
});
