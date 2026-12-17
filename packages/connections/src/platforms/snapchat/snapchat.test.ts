import { createDecipheriv } from "node:crypto";
import { Effect } from "effect";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { canResumePublish, confirmedPublication } from "../../publish-recovery";
import { ConnectionStore } from "../../services/connection-store";
import type { PublishContext } from "../../types";
import { api, snapchatAuth } from "./auth";
import { snapchatPublisher } from "./publish";
import { snapchatRules } from "./rules";

const id = "d6ed1cac-e0cd-4109-bf04-539cb8591838";
const mediaId = "abed133c-0b1b-4676-8808-3dd6cc164909";
const path =
  "/us/v1/public_profiles/" + id + "/media/" + mediaId + "/multipart-upload";
const ok = { request_status: "SUCCESS" };
const profile = { ...ok, public_profile: { id, display_name: "Test" } };
const media = { ...ok, media_id: mediaId, add_path: path, finalize_path: path };
const source = "https://cdn.example.org/test.mp4";
const video = { url: source, mediaType: "VIDEO" as const, durationSeconds: 12 };
const token = {
  token_type: "Bearer",
  scope: "snapchat-profile-api",
  access_token: "access",
  refresh_token: "refresh",
  expires_in: 3600,
};
const input: PublishContext = {
  persistProviderState: async () => undefined,
  socialProviderId: "account",
  content: {
    postId: "post",
    socialProviderId: "account",
    content: [
      { text: "Hello", media: [video], tags: [], name: "Spotlight", order: 0 },
    ],
    providerSettings: {
      type: "SNAPCHAT",
      socialProviderId: "account",
      settings: { locale: "fr_CA" },
    },
  },
};
const account = () => ({
  _id: "account",
  socialType: "SNAPCHAT" as const,
  accessToken: "access",
  profileId: id,
  refreshToken: "refresh",
  expiresIn: Date.now() + 3_500_000,
});
const publish = (
  overrides: Partial<PublishContext> = {},
  load: () => ReturnType<typeof account> | null = account
) =>
  snapchatPublisher.publish({ ...input, ...overrides }).pipe(
    Effect.provideService(ConnectionStore, {
      getSocialProviderWithDecryptedTokens: () => Effect.sync(load),
      updateSocialProvider: () => Effect.void,
    }),
    Effect.result,
    Effect.runPromise
  );
const callback = () => ({
  code: "code",
  state: "verified",
  userId: "user",
  error: null,
  errorReason: null,
  upsert: vi.fn().mockResolvedValue({ status: "created" }),
  temporaryStore: { get: vi.fn(), put: vi.fn(), delete: vi.fn() },
});
beforeEach(() => {
  vi.stubEnv("SNAPCHAT_CLIENT_ID", "client");
  vi.stubEnv("SNAPCHAT_CLIENT_SECRET", "secret");
  vi.stubEnv("SNAPCHAT_CALLBACK_URL", "https://api.example.org/callback");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("requests only profile access, exchanges the code and binds the authorized profile", async () => {
  const url = new URL(await snapchatAuth.getConnectUrl({ state: "verified" }));
  expect(url.searchParams.get("scope")).toBe(token.scope);
  expect(url.searchParams.get("state")).toBe("verified");
  expect(url.href).not.toContain("secret");
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json(token))
    .mockResolvedValueOnce(Response.json(profile));
  vi.stubGlobal("fetch", request);
  const ctx = callback();
  await snapchatAuth.handleCallback(ctx);
  expect(request.mock.calls[0]?.[1].body.get("grant_type")).toBe(
    "authorization_code"
  );
  expect(request.mock.calls[1]?.[0]).toBe(
    api + "/v1/public_profiles/my_profile"
  );
  expect(ctx.upsert).toHaveBeenCalledWith(
    expect.objectContaining({
      profileId: id,
      socialType: "SNAPCHAT",
      accessToken: "access",
      refreshToken: "refresh",
    })
  );
});

it("rejects incomplete grants and lost profile permission", async () => {
  for (const invalid of [
    { scope: "snapchat-marketing-api" },
    { refresh_token: "" },
  ]) {
    const request = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ ...token, ...invalid }));
    vi.stubGlobal("fetch", request);
    const ctx = callback();
    await snapchatAuth.handleCallback(ctx);
    expect(ctx.upsert).not.toHaveBeenCalled();
  }
  const request = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 403 }));
  vi.stubGlobal("fetch", request);
  expect(await publish()).toMatchObject({ failure: { code: "TOKEN_EXPIRED" } });
  expect(request).toHaveBeenCalledTimes(1);
});

it("refreshes with offline credentials and captures the rotation", async () => {
  const request = vi.fn().mockResolvedValueOnce(Response.json(token));
  vi.stubGlobal("fetch", request);
  const rotated = await Effect.runPromise(
    snapchatAuth.refreshToken!({
      socialProviderId: "account",
      refreshToken: "old",
    })
  );
  expect(rotated.refreshToken).toBe("refresh");
  expect(request.mock.calls[0]?.[1].body.get("refresh_token")).toBe("old");
});

const inspect = (size: number) =>
  new Response(null, {
    headers: { "content-length": String(size), "content-type": "video/mp4" },
  });
const range = (start: number, end: number, total: number) =>
  new Response(new Uint8Array(end - start + 1).fill(start === 0 ? 7 : 15), {
    status: 206,
    headers: { "content-range": "bytes " + start + "-" + end + "/" + total },
  });
it.each([
  ["create", 2],
  ["part", 4],
  ["finalize", 5],
] as const)("stops before Spotlight media %s when the attempt is superseded", async (_, limit) => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json(profile))
    .mockResolvedValueOnce(inspect(20))
    .mockResolvedValueOnce(Response.json(media))
    .mockResolvedValueOnce(range(0, 19, 20))
    .mockResolvedValueOnce(Response.json(ok))
    .mockResolvedValueOnce(Response.json(ok));
  vi.stubGlobal("fetch", request);
  const save = vi.fn();
  const result = await publish({
    persistProviderState: save,
    isPublishActive: async (profileId) =>
      profileId === id && request.mock.calls.length < limit,
  });
  expect(request).toHaveBeenCalledTimes(limit);
  expect(save).not.toHaveBeenCalled();
  expect(result).toMatchObject({ failure: { code: "PROFILE_NOT_FOUND" } });
});
it("does not send a Spotlight part when the video size changes after inspection", async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json(profile))
    .mockResolvedValueOnce(inspect(20))
    .mockResolvedValueOnce(Response.json(media))
    .mockResolvedValueOnce(range(0, 19, 25))
    .mockResolvedValueOnce(Response.json(ok));
  vi.stubGlobal("fetch", request);
  const save = vi.fn();
  const result = await publish({ persistProviderState: save });
  expect(request).toHaveBeenCalledTimes(4);
  expect(save).not.toHaveBeenCalled();
  expect(result).toMatchObject({ failure: { code: "PUBLISH_REJECTED" } });
});
it("uploads one CBC stream across bounded reads before submitting the exact finalized media", async () => {
  const part = 8 * 1024 * 1024;
  const size = part + 17;
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json(profile))
    .mockResolvedValueOnce(inspect(size))
    .mockResolvedValueOnce(Response.json(media))
    .mockResolvedValueOnce(range(0, part - 1, size))
    .mockResolvedValueOnce(Response.json(ok))
    .mockResolvedValueOnce(range(part, size - 1, size))
    .mockResolvedValueOnce(Response.json(ok))
    .mockResolvedValueOnce(Response.json(ok))
    .mockResolvedValueOnce(Response.json({ ...ok, spotlight_id: "posted-id" }));
  vi.stubGlobal("fetch", request);
  const save = vi.fn().mockResolvedValue(undefined);
  const checks: number[] = [];
  const result = await publish({
    persistProviderState: save,
    isPublishActive: async (profileId) => {
      checks.push(request.mock.calls.length);
      return profileId === id;
    },
  });
  expect(result).toMatchObject({ success: { platformPostId: "posted-id" } });
  // Create, each part after its range read, then finalize.
  expect(checks).toEqual([2, 4, 6, 7]);
  const credentials = JSON.parse(request.mock.calls[2]?.[1].body);
  const decipher = createDecipheriv(
    "aes-256-cbc",
    Buffer.from(credentials.key, "base64"),
    Buffer.from(credentials.iv, "base64")
  );
  const decoded: Buffer[] = [];
  for (const index of [4, 6]) {
    const [url, options] = request.mock.calls[index]!;
    expect(url).toBe(api + path);
    expect(options.body.get("action")).toBe("ADD");
    expect(options.body.get("part_number")).toBe(index === 4 ? "1" : "2");
    decoded.push(
      decipher.update(
        new Uint8Array(await options.body.get("file").arrayBuffer())
      )
    );
  }
  decoded.push(decipher.final());
  expect(
    Buffer.concat(decoded).equals(
      Buffer.concat([Buffer.alloc(part, 7), Buffer.alloc(17, 15)])
    )
  ).toBe(true);
  expect(request.mock.calls[7]?.[1].body.get("action")).toBe("FINALIZE");
  expect(request.mock.calls[8]?.[0]).toBe(
    api + "/v1/public_profiles/" + id + "/spotlights"
  );
  expect(JSON.parse(request.mock.calls[8]?.[1].body)).toEqual({
    media_id: mediaId,
    locale: "fr_CA",
    description: "Hello",
  });
  expect(save.mock.invocationCallOrder[1]).toBeLessThan(
    request.mock.invocationCallOrder[8]!
  );
  expect(save.mock.calls[1]?.[0]).toEqual({
    snapchatAttempt: {
      profileId: id,
      mediaId,
      postId: "post",
      connectionId: "account",
      locale: "fr_CA",
    },
  });
  const state = save.mock.calls[2]?.[0];
  const settings = { platform: "SNAPCHAT", values: { locale: "fr_CA" } };
  const target = {
    profileId: id,
    connectionId: "account",
    postId: "post",
    username: "profile",
  };
  const recover = (state: Record<string, unknown>) =>
    confirmedPublication("SNAPCHAT", settings, state, 1, target);
  expect(recover(state)).toEqual({
    platformPostId: "posted-id",
    platformPostUrl: "https://www.snapchat.com/spotlight/posted-id",
  });
  expect(canResumePublish("SNAPCHAT", state, "expired-lease")).toBe(false);
  expect(recover({ ...state, ...save.mock.calls[1]?.[0] })).toBeUndefined();
  expect(
    confirmedPublication("SNAPCHAT", settings, state, 2, target)
  ).toBeUndefined();
  for (const change of [
    { profileId: crypto.randomUUID() },
    { connectionId: "other" },
    { postId: "other" },
    { locale: "en_US" },
    { spotlightId: "../x" },
    { spotlightId: "" },
  ]) {
    expect(recover({ ...state, ...change })).toBeUndefined();
  }
});

it("stops before sending credentials to unrelated media paths", async () => {
  for (const add_path of [
    "https://wrong.example/" + path,
    path.replace(id, crypto.randomUUID()),
  ]) {
    const request = vi
      .fn()
      .mockResolvedValueOnce(Response.json(profile))
      .mockResolvedValueOnce(inspect(20))
      .mockResolvedValueOnce(Response.json({ ...media, add_path }));
    vi.stubGlobal("fetch", request);
    expect(await publish()).toMatchObject({
      failure: { code: "PUBLISH_REJECTED" },
    });
    expect(request).toHaveBeenCalledTimes(3);
  }
});

it("never turns a request ID into a Spotlight ID or submits a checkpoint twice", async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json(profile))
    .mockResolvedValueOnce(inspect(20))
    .mockResolvedValueOnce(Response.json(media))
    .mockResolvedValueOnce(range(0, 19, 20))
    .mockResolvedValueOnce(Response.json(ok))
    .mockResolvedValueOnce(Response.json(ok))
    .mockResolvedValueOnce(
      Response.json({ ...ok, request_id: "tracking-only" })
    );
  vi.stubGlobal("fetch", request);
  const save = vi.fn().mockResolvedValue(undefined);
  expect(await publish({ persistProviderState: save })).toMatchObject({
    failure: { code: "AMBIGUOUS_PUBLISH" },
  });
  expect(
    await publish({ providerState: save.mock.calls[1]?.[0] })
  ).toMatchObject({ failure: { code: "AMBIGUOUS_PUBLISH" } });
  expect(request).toHaveBeenCalledTimes(7);
});

it("rejects long descriptions, multiple assets and out of range video durations", () => {
  for (const durationSeconds of [4, 301]) {
    expect(
      snapchatRules.validate({
        text: "",
        media: [{ ...video, durationSeconds }],
      }).valid
    ).toBe(false);
  }
  expect(
    snapchatRules.validate({ text: "a".repeat(161), media: [video] }).valid
  ).toBe(false);
  expect(
    snapchatRules.validate({ text: "", media: [video, video] }).valid
  ).toBe(false);
});

it("recovers a finalized upload only for the same approved Spotlight and authorized profile", async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json(profile))
    .mockResolvedValueOnce(inspect(20))
    .mockResolvedValueOnce(Response.json(media))
    .mockResolvedValueOnce(range(0, 19, 20))
    .mockResolvedValueOnce(Response.json(ok))
    .mockResolvedValueOnce(Response.json(ok));
  vi.stubGlobal("fetch", request);
  const save = vi
    .fn()
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error("lost lease"))
    .mockResolvedValue(undefined);
  expect(
    await publish({ providerState: {}, persistProviderState: save })
  ).toMatchObject({ failure: { code: "PUBLISH_REJECTED" } });
  expect(request).toHaveBeenCalledTimes(6);
  const ready = save.mock.calls[0]?.[0];
  const target = { profileId: id, segmentCount: 1 };
  expect(canResumePublish("SNAPCHAT", ready, "expired-lease", target)).toBe(
    true
  );
  expect(
    canResumePublish("SNAPCHAT", ready, "expired-lease", {
      ...target,
      profileId: crypto.randomUUID(),
    })
  ).toBe(false);
  expect(
    canResumePublish("SNAPCHAT", ready, "expired-lease", {
      ...target,
      segmentCount: 2,
    })
  ).toBe(false);
  expect(JSON.stringify(ready)).not.toContain(source);
  const attempt = save.mock.calls[1]?.[0];
  for (const state of [
    attempt,
    { ...ready, ...attempt },
    { unknown: true },
    { snapchatReady: { ...ready.snapchatReady, finalizedAt: 1 } },
  ]) {
    expect(canResumePublish("SNAPCHAT", state, "retryable-error", target)).toBe(
      false
    );
    expect(await publish({ providerState: state })).toMatchObject({
      failure: { code: "AMBIGUOUS_PUBLISH" },
    });
  }
  const segment = input.content.content[0]!;
  for (const change of [
    { postId: "other" },
    { content: [{ ...segment, text: "changed" }] },
    { content: [{ ...segment, media: [{ ...video, url: source + "2" }] }] },
    { providerSettings: undefined },
  ]) {
    expect(
      await publish({
        providerState: ready,
        content: { ...input.content, ...change },
      })
    ).toMatchObject({ failure: { code: "AMBIGUOUS_PUBLISH" } });
  }
  expect(request).toHaveBeenCalledTimes(6);
  request.mockResolvedValueOnce(new Response(null, { status: 403 }));
  expect(await publish({ providerState: ready })).toMatchObject({
    failure: { code: "TOKEN_EXPIRED" },
  });
  request
    .mockResolvedValueOnce(Response.json(profile))
    .mockResolvedValueOnce(Response.json({ ...ok, spotlight_id: "recovered" }));
  expect(
    await publish({ providerState: ready, persistProviderState: save })
  ).toMatchObject({ success: { platformPostId: "recovered" } });
  expect(request).toHaveBeenCalledTimes(9);
  expect(JSON.parse(request.mock.calls[8]?.[1].body)).toEqual({
    media_id: mediaId,
    locale: "fr_CA",
    description: "Hello",
  });
  expect(save.mock.calls[2]?.[0]).toEqual(attempt);
});

it("resumes finalized workspace media after both signed URLs rotate without accepting a changed object", async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json(profile))
    .mockResolvedValueOnce(inspect(20))
    .mockResolvedValueOnce(Response.json(media))
    .mockResolvedValueOnce(range(0, 19, 20))
    .mockResolvedValueOnce(Response.json(ok))
    .mockResolvedValueOnce(Response.json(ok));
  vi.stubGlobal("fetch", request);
  const save = vi
    .fn()
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error("lease lost"))
    .mockResolvedValue(undefined);
  const asset = (signature: string, bucketKey = "workspace/a.mp4") => {
    const url =
      "https://media.delulu.social/" +
      bucketKey +
      "?X-Amz-Signature=" +
      signature;
    return {
      ...input.content,
      content: [
        {
          ...input.content.content[0]!,
          media: [{ ...video, bucketKey, url, bucketUrl: url }],
        },
      ],
    };
  };
  expect(
    await publish({ content: asset("old"), persistProviderState: save })
  ).toMatchObject({ failure: { code: "PUBLISH_REJECTED" } });
  const ready = save.mock.calls[0]![0];
  expect(JSON.stringify(ready)).not.toContain("Signature");
  const resume = (content: PublishContext["content"]) =>
    publish({ providerState: ready, content, persistProviderState: save });
  expect(await resume(asset("new", "workspace/b.mp4"))).toMatchObject({
    failure: { code: "AMBIGUOUS_PUBLISH" },
  });
  const changed = asset("new");
  changed.content[0]!.text = "other";
  expect(await resume(changed)).toMatchObject({
    failure: { code: "AMBIGUOUS_PUBLISH" },
  });
  expect(request).toHaveBeenCalledTimes(6);
  request
    .mockResolvedValueOnce(Response.json(profile))
    .mockResolvedValueOnce(Response.json({ ...ok, spotlight_id: "reused" }));
  expect(await resume(asset("new"))).toMatchObject({
    success: { platformPostId: "reused" },
  });
  expect(request).toHaveBeenCalledTimes(8);
  expect(JSON.parse(request.mock.calls[7]![1].body).media_id).toBe(mediaId);
});

it("matches a saved Spotlight worker result to its attempt or published receipt", () => {
  const owner = {
    profileId: id,
    postId: "post",
    connectionId: "account",
    locale: "fr_CA",
  };
  const result = {
    platformId: "account",
    postId: "post",
    platformPostId: "posted",
    platformPostUrl: "https://www.snapchat.com/spotlight/posted",
    postedAt: new Date(),
  };
  const attempt = { snapchatAttempt: { ...owner, mediaId } };
  const receipt = {
    ...owner,
    stage: "spotlight_published",
    spotlightId: "posted",
  };
  const recover = (state: Record<string, unknown>, execution = result) =>
    confirmedPublication(
      "SNAPCHAT",
      { platform: "SNAPCHAT", values: { locale: "fr_CA" } },
      {
        ...state,
        executionOutcome: { status: "PUBLISHED", result: execution },
      },
      1,
      { ...owner, username: null },
      execution
    );
  for (const valid of [attempt, receipt]) {
    expect(recover(valid)?.platformPostId).toBe("posted");
    expect(
      recover(valid, { ...result, platformId: "another" })
    ).toBeUndefined();
    expect(recover(valid, { ...result, postId: "another" })).toBeUndefined();
    expect(
      recover(valid, { ...result, platformPostId: "../x" })
    ).toBeUndefined();
  }
  expect(recover({ ...receipt, spotlightId: "other" })).toBeUndefined();
  expect(recover({ ...receipt, ...attempt })).toBeUndefined();
  expect(
    recover({ ...receipt, profileId: crypto.randomUUID() })
  ).toBeUndefined();
  expect(
    recover({
      snapchatAttempt: { ...attempt.snapchatAttempt, locale: "en_US" },
    })
  ).toBeUndefined();
  expect(
    recover({ snapchatAttempt: { profileId: id, mediaId } })
  ).toBeUndefined();
});

it("requires durable progress and matching settings before uploading", async () => {
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  for (const overrides of [
    { persistProviderState: undefined },
    { socialProviderId: "other" },
    {
      content: {
        ...input.content,
        providerSettings: {
          type: "SNAPCHAT" as const,
          socialProviderId: "account",
          settings: { locale: "invalid" },
        },
      },
    },
  ]) {
    expect(await publish(overrides)).toMatchObject({
      failure: { code: "PUBLISH_REJECTED" },
    });
  }
  expect(request).not.toHaveBeenCalled();
});

it.each([
  "disconnect",
  "transfer",
  "profile",
  "rotation",
  "rotation to another profile",
] as const)("checks the current grant after finalizing Spotlight media (%s)", async (change) => {
  let current: ReturnType<typeof account> | null = account();
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json(profile))
    .mockResolvedValueOnce(inspect(20))
    .mockResolvedValueOnce(Response.json(media))
    .mockResolvedValueOnce(range(0, 19, 20))
    .mockResolvedValueOnce(Response.json(ok))
    .mockResolvedValueOnce(Response.json(ok))
    .mockResolvedValueOnce(
      Response.json(
        change === "rotation to another profile"
          ? {
              ...ok,
              public_profile: {
                ...profile.public_profile,
                id: crypto.randomUUID(),
              },
            }
          : profile
      )
    )
    .mockResolvedValueOnce(Response.json({ ...ok, spotlight_id: "posted" }));
  vi.stubGlobal("fetch", request);
  const save = vi.fn(async (state: Record<string, unknown>) => {
    if ("snapchatReady" in state) {
      const rotated = { ...account(), accessToken: "rotated" };
      current = {
        disconnect: null,
        transfer: { ...account(), _id: "different" },
        profile: { ...account(), profileId: crypto.randomUUID() },
        rotation: rotated,
        "rotation to another profile": rotated,
      }[change];
    }
  });
  const result = await publish({ persistProviderState: save }, () => current);
  if (change === "rotation") {
    expect(result).toMatchObject({ success: { platformPostId: "posted" } });
    expect(request.mock.calls[6]?.[0]).toBe(
      api + "/v1/public_profiles/my_profile"
    );
    expect(request.mock.calls[7]?.[1].headers.Authorization).toBe(
      "Bearer rotated"
    );
  } else {
    expect(request).toHaveBeenCalledTimes(
      change === "rotation to another profile" ? 7 : 6
    );
    expect(save).toHaveBeenCalledTimes(1);
    expect(result._tag).toBe("Failure");
  }
});
