import { Effect } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { ConnectionStore } from "../../services/connection-store";
import { farcasterPublisher } from "./publish";
import { farcasterRules } from "./rules";

const idemPattern = /^[a-f0-9]{16}$/;
const signerUuid = "19d0c5fd-9b33-4a48-a0e2-bc7b0555baec";
const signer = { signer_uuid: signerUuid, status: "approved", fid: 42 };
const hash = "0x" + "a".repeat(40);
const success = { success: true, cast: { author: { fid: 42 }, hash } };
const image = { mediaType: "IMAGE" as const, url: "https://example.org/a.png" };
const accessToken = JSON.stringify({ signerUuid, apiKey: "secret" });
const publish = (token = accessToken) =>
  farcasterPublisher
    .publish({
      socialProviderId: "target",
      content: {
        socialProviderId: "target",
        postId: "post",
        content: [
          {
            text: "Hello",
            media: [image, image],
            name: "cast",
            order: 0,
            tags: [],
          },
        ],
        providerSettings: {
          type: "FARCASTER",
          socialProviderId: "target",
          settings: { channelId: "dev" },
        },
      },
    })
    .pipe(
      Effect.provideService(ConnectionStore, {
        getSocialProviderWithDecryptedTokens: () =>
          Effect.succeed({
            _id: "target",
            socialType: "FARCASTER",
            accessToken: token,
            profileId: "42",
          }),
        updateSocialProvider: () => Effect.void,
      }),
      Effect.result,
      Effect.runPromise
    );

afterEach(() => {
  vi.unstubAllGlobals();
});

it("checks the signer and uses a stable cast key for retry", async () => {
  const request = vi
    .fn()
    .mockImplementation(async (_url: string, init: RequestInit) =>
      Response.json(init.method === "POST" ? success : signer)
    );
  vi.stubGlobal("fetch", request);
  for (const index of [0, 2]) {
    expect(await publish()).toMatchObject({
      _tag: "Success",
      success: { platformPostId: hash },
    });
    expect(String(request.mock.calls[index]?.[0])).toBe(
      "https://api.neynar.com/v2/farcaster/signer/?signer_uuid=" + signerUuid
    );
    const [url, init] = request.mock.calls[index + 1]!;
    expect(url).toBe("https://api.neynar.com/v2/farcaster/cast/");
    expect(init).toMatchObject({
      headers: { "x-api-key": "secret" },
      redirect: "manual",
    });
    expect(JSON.parse(init.body)).toEqual({
      text: "Hello",
      signer_uuid: signerUuid,
      channel_id: "dev",
      embeds: [{ url: image.url }, { url: image.url }],
      idem: expect.stringMatching(idemPattern),
    });
  }
  expect(request.mock.calls[1]?.[1].body).toBe(request.mock.calls[3]?.[1].body);
});

it("rejects legacy tokens, pending, substituted and reassigned signers before casting", async () => {
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  expect(await publish("legacy")).toMatchObject({
    failure: { code: "TOKEN_EXPIRED" },
  });
  expect(request).not.toHaveBeenCalled();
  for (const invalid of [
    { status: "pending" },
    { signer_uuid: crypto.randomUUID() },
    { fid: 43 },
  ]) {
    request.mockResolvedValueOnce(Response.json({ ...signer, ...invalid }));
    expect(await publish()).toMatchObject({
      failure: { code: "TOKEN_EXPIRED" },
    });
  }
  expect(request).toHaveBeenCalledTimes(3);
});

it("preserves uncertainty on missing, invalid or foreign receipts and lost responses", async () => {
  for (const reply of [
    {},
    { ...success, success: false },
    { ...success, cast: { hash, author: { fid: 2 } } },
    { ...success, cast: { hash: "", author: { fid: 42 } } },
    null,
  ]) {
    const request = vi.fn().mockResolvedValueOnce(Response.json(signer));
    if (reply) {
      request.mockResolvedValueOnce(Response.json(reply));
    } else {
      request.mockRejectedValueOnce(new Error("secret"));
    }
    vi.stubGlobal("fetch", request);
    const result = await publish();
    expect(result).toMatchObject({ failure: { code: "AMBIGUOUS_PUBLISH" } });
    expect(JSON.stringify(result)).not.toContain("secret");
    expect(request).toHaveBeenCalledTimes(2);
  }
});

it("counts UTF-8 bytes and refuses unsupported embeds", () => {
  expect(
    farcasterRules.validate({ text: "🙂".repeat(80), media: [] }).valid
  ).toBe(true);
  expect(
    farcasterRules.validate({ text: "🙂".repeat(81), media: [] }).valid
  ).toBe(false);
  for (const media of [
    [image, image, image],
    [{ ...image, url: "data:bad" }],
    [{ ...image, url: "https://assets.test/leaf.jpg?X-Amz-Signature=test" }],
    [{ ...image, url: "https://user:pass@assets.test/leaf.jpg" }],
    [{ ...image, mediaType: "VIDEO" as const }],
  ]) {
    expect(farcasterRules.validate({ text: "Hello", media }).valid).toBe(false);
  }
});
