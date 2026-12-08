import { afterEach, describe, expect, it, vi } from "vitest";

const { send } = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("@aws-sdk/client-lambda", () => ({
  LambdaClient: class {
    send = send;
  },
  InvokeCommand: class {
    constructor(public input: unknown) {}
  },
}));

import { resolveInstagramMedia } from "./instagram-resolver";

describe("private resolver invocation", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetAllMocks();
  });

  it("invokes the configured function with only the canonical link", async () => {
    vi.stubEnv("INSTAGRAM_RESOLVER_FUNCTION_NAME", "private-resolver");
    send.mockResolvedValue({
      Payload: Buffer.from(
        JSON.stringify({ videoUrl: "https://video.cdninstagram.com/clip.mp4" })
      ),
    });
    expect(
      await resolveInstagramMedia("https://www.instagram.com/reel/abc/")
    ).toBe("https://video.cdninstagram.com/clip.mp4");
    const command = send.mock.calls[0][0];
    expect(command.input.FunctionName).toBe("private-resolver");
    expect(JSON.parse(command.input.Payload.toString())).toEqual({
      url: "https://www.instagram.com/reel/abc/",
    });
  });

  it("fails clearly when the backend is not configured", async () => {
    vi.stubEnv("INSTAGRAM_RESOLVER_FUNCTION_NAME", "");
    await expect(resolveInstagramMedia("link")).rejects.toMatchObject({
      statusCode: 503,
    });
    expect(send).not.toHaveBeenCalled();
  });

  it("propagates access blocks and timeouts without retrying", async () => {
    vi.stubEnv("INSTAGRAM_RESOLVER_FUNCTION_NAME", "private-resolver");
    for (const statusCode of [413, 422, 504]) {
      send.mockResolvedValueOnce({
        Payload: Buffer.from(
          JSON.stringify({ statusCode, error: "Resolution failed" })
        ),
      });
      await expect(resolveInstagramMedia("link")).rejects.toMatchObject({
        statusCode,
      });
    }
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("rejects worker crashes, missing media, and untrusted returned URLs", async () => {
    vi.stubEnv("INSTAGRAM_RESOLVER_FUNCTION_NAME", "private-resolver");
    send.mockResolvedValueOnce({ FunctionError: "Unhandled" });
    await expect(resolveInstagramMedia("link")).rejects.toMatchObject({
      statusCode: 502,
    });
    send.mockResolvedValueOnce({ Payload: Buffer.from("{}") });
    await expect(resolveInstagramMedia("link")).rejects.toMatchObject({
      statusCode: 502,
    });
    send.mockResolvedValueOnce({
      Payload: Buffer.from(
        JSON.stringify({ videoUrl: "https://127.0.0.1/video.mp4" })
      ),
    });
    await expect(resolveInstagramMedia("link")).rejects.toMatchObject({
      statusCode: 400,
    });
  });
  it("treats malformed worker responses as upstream failures", async () => {
    vi.stubEnv("INSTAGRAM_RESOLVER_FUNCTION_NAME", "private-resolver");
    for (const payload of ["not-json", "null", "[]"]) {
      send.mockResolvedValueOnce({ Payload: Buffer.from(payload) });
      await expect(resolveInstagramMedia("link")).rejects.toMatchObject({
        statusCode: 502,
      });
    }
  });
});
