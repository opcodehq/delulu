import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildTelegramEdit,
  buildTelegramSend,
  isTelegramNotModified,
  redactTelegramSecrets,
  telegramMessageIds,
  telegramRequest,
} from "./bot-api";

const token = "123456:AAH-secret_token_value_abcdefghij";
afterEach(() => vi.unstubAllGlobals());

const stubFetch = (implementation: (...args: unknown[]) => unknown) => {
  const fetch = vi.fn(implementation);
  vi.stubGlobal("fetch", fetch);
  return fetch;
};

describe("telegramRequest classification", () => {
  it("posts JSON to the method URL and returns the result", async () => {
    const fetch = stubFetch(async () =>
      Response.json({ ok: true, result: { message_id: 7 } })
    );
    expect(
      await telegramRequest(token, "sendMessage", { chat_id: 1, text: "hi" })
    ).toEqual({ ok: true, result: { message_id: 7 } });
    const [url, init] = fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`https://api.telegram.org/bot${token}/sendMessage`);
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("manual");
    expect(JSON.parse(String(init.body))).toEqual({ chat_id: 1, text: "hi" });
  });

  it("never calls Telegram with a malformed token", async () => {
    const fetch = stubFetch(async () => Response.json({ ok: true }));
    expect(await telegramRequest("not-a-token", "getMe")).toMatchObject({
      ok: false,
      delivery: "not_sent",
      reason: "invalid_token",
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    [400, "Bad Request: chat not found", "rejected"],
    [403, "Forbidden: bot is not a member of the channel chat", "rejected"],
    [429, "Too Many Requests: retry after 5", "rate_limited"],
  ])("treats a definite %i answer as not sent", async (status, description, reason) => {
    stubFetch(async () =>
      Response.json(
        {
          ok: false,
          error_code: status,
          description,
          ...(status === 429 ? { parameters: { retry_after: 5 } } : {}),
        },
        { status }
      )
    );
    expect(await telegramRequest(token, "sendMessage")).toEqual({
      ok: false,
      status,
      delivery: "not_sent",
      reason,
      description,
      ...(status === 429 ? { retryAfterMs: 5000 } : {}),
    });
  });

  it("treats server errors, timeouts, lost connections and unreadable answers as unknown", async () => {
    stubFetch(async () =>
      Response.json({ ok: false, error_code: 502 }, { status: 502 })
    );
    expect(await telegramRequest(token, "sendMessage")).toMatchObject({
      delivery: "unknown",
      reason: "server_error",
    });
    stubFetch(async () => {
      throw new DOMException("The operation timed out", "TimeoutError");
    });
    expect(await telegramRequest(token, "sendMessage")).toMatchObject({
      status: 0,
      delivery: "unknown",
      reason: "timeout",
    });
    stubFetch(async () => {
      throw new TypeError("fetch failed");
    });
    expect(await telegramRequest(token, "sendMessage")).toMatchObject({
      delivery: "unknown",
      reason: "network_error",
    });
    stubFetch(async () => new Response("<html>gateway</html>"));
    expect(await telegramRequest(token, "sendMessage")).toMatchObject({
      delivery: "unknown",
      reason: "invalid_response",
    });
  });

  it("redacts the token from errors and provider descriptions", async () => {
    stubFetch(async () => {
      throw new Error(`https://api.telegram.org/bot${token}/sendMessage`);
    });
    const failure = await telegramRequest(token, "sendMessage");
    expect(JSON.stringify(failure)).not.toContain("secret_token");
    stubFetch(async () =>
      Response.json(
        { ok: false, error_code: 400, description: `bad bot${token} here` },
        { status: 400 }
      )
    );
    const echoed = await telegramRequest(token, "sendMessage");
    expect(JSON.stringify(echoed)).not.toContain("secret_token");
    expect(redactTelegramSecrets(`x ${token} y`)).toBe("x [redacted] y");
  });

  it("recognizes an unchanged edit as a definite answer", async () => {
    stubFetch(async () =>
      Response.json(
        {
          ok: false,
          error_code: 400,
          description: "Bad Request: message is not modified",
        },
        { status: 400 }
      )
    );
    const failure = await telegramRequest(token, "editMessageText");
    expect(!failure.ok && isTelegramNotModified(failure)).toBe(true);
  });
});

describe("Telegram request shapes", () => {
  const base = {
    chatId: "-1001234567890",
    text: "Launch is live",
    entities: [{ type: "bold" as const, offset: 0, length: 6 }],
  };

  it("sends text with entities, preview, notification, topic and reply options", () => {
    expect(
      buildTelegramSend({
        ...base,
        threadId: "42",
        attachments: [],
        disableLinkPreview: true,
        silent: true,
        replyToMessageId: "17",
      })
    ).toEqual({
      method: "sendMessage",
      body: {
        chat_id: -1_001_234_567_890,
        message_thread_id: 42,
        disable_notification: true,
        reply_parameters: {
          message_id: 17,
          allow_sending_without_reply: false,
        },
        text: "Launch is live",
        entities: [{ type: "bold", offset: 0, length: 6 }],
        link_preview_options: { is_disabled: true },
      },
    });
  });

  it("keeps public channel usernames as strings and omits empty options", () => {
    expect(
      buildTelegramSend({
        chatId: "@deluluchannel",
        text: "plain",
        entities: [],
        attachments: [],
      })
    ).toEqual({
      method: "sendMessage",
      body: { chat_id: "@deluluchannel", text: "plain" },
    });
  });

  it.each([
    ["photo", "sendPhoto"],
    ["video", "sendVideo"],
    ["document", "sendDocument"],
  ] as const)("sends a single %s with a caption", (kind, method) => {
    expect(
      buildTelegramSend({
        ...base,
        attachments: [{ kind, url: "https://cdn.example.com/a" }],
      })
    ).toEqual({
      method,
      body: {
        chat_id: -1_001_234_567_890,
        [kind]: "https://cdn.example.com/a",
        caption: "Launch is live",
        caption_entities: [{ type: "bold", offset: 0, length: 6 }],
      },
    });
  });

  it("sends an album with the caption on the first item", () => {
    expect(
      buildTelegramSend({
        ...base,
        silent: true,
        attachments: [
          { kind: "photo", url: "https://cdn.example.com/1" },
          { kind: "video", url: "https://cdn.example.com/2" },
        ],
      })
    ).toEqual({
      method: "sendMediaGroup",
      body: {
        chat_id: -1_001_234_567_890,
        disable_notification: true,
        media: [
          {
            type: "photo",
            media: "https://cdn.example.com/1",
            caption: "Launch is live",
            caption_entities: [{ type: "bold", offset: 0, length: 6 }],
          },
          { type: "video", media: "https://cdn.example.com/2" },
        ],
      },
    });
  });

  it("edits text or only the caption of a media message", () => {
    expect(
      buildTelegramEdit({
        ...base,
        messageId: "9",
        hasMedia: false,
        disableLinkPreview: true,
      })
    ).toEqual({
      method: "editMessageText",
      body: {
        chat_id: -1_001_234_567_890,
        message_id: 9,
        text: "Launch is live",
        entities: [{ type: "bold", offset: 0, length: 6 }],
        link_preview_options: { is_disabled: true },
      },
    });
    expect(
      buildTelegramEdit({ ...base, messageId: "9", hasMedia: true }).method
    ).toBe("editMessageCaption");
  });

  it("accepts only complete message receipts", () => {
    expect(telegramMessageIds({ message_id: 5 })).toEqual(["5"]);
    expect(telegramMessageIds([{ message_id: 5 }, { message_id: 6 }])).toEqual([
      "5",
      "6",
    ]);
    expect(telegramMessageIds([{ message_id: 5 }, {}])).toBeNull();
    expect(telegramMessageIds([])).toBeNull();
    expect(telegramMessageIds(true)).toBeNull();
  });
});
