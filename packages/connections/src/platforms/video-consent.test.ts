import { afterEach, expect, it, vi } from "vitest";
import { tiktokAuth } from "./tiktok/auth";
import { youtubeAuth } from "./youtube/auth";

afterEach(() => vi.unstubAllGlobals());
const tiktok = "user.info.basic,video.publish,user.info.profile";
const youtube =
  "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly";
const videoApps = [
  {
    auth: tiktokAuth,
    scope: tiktok,
    provider: "TIKTOK",
    profile: {
      data: {
        user: { open_id: "channel", username: "test", display_name: "Test" },
      },
    },
  },
  {
    auth: youtubeAuth,
    scope: youtube,
    provider: "YOUTUBE",
    profile: { items: [{ id: "channel", snippet: { title: "Test" } }] },
  },
];
const token = {
  access_token: "access",
  refresh_token: "refresh",
  expires_in: 1000,
  open_id: "channel",
};
const context = () => ({
  code: "code",
  error: null,
  errorReason: null,
  userId: "user",
  upsert: vi.fn().mockResolvedValue({ status: "created" }),
  temporaryStore: { get: vi.fn(), put: vi.fn(), delete: vi.fn() },
});
it.each(
  videoApps
)("requests only channel and publishing permissions for $provider", async ({
  auth,
  scope,
  profile,
}) => {
  const url = new URL(await auth.getConnectUrl());
  expect(url.searchParams.get("scope")).toBe(scope);
  const ctx = context();
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(Response.json({ ...token, scope }))
      .mockResolvedValueOnce(Response.json(profile))
  );
  await auth.handleCallback(ctx);
  expect(ctx.upsert).toHaveBeenCalledWith(
    expect.objectContaining({ profileId: "channel", refreshToken: "refresh" })
  );
});
for (const { auth, scope, provider, profile } of videoApps) {
  it.each([
    { scope: "user.info.basic" },
    { scope: undefined },
    { refresh_token: "" },
    { access_token: "" },
    { expires_in: 0 },
  ])("rejects an incomplete " + provider + " grant %j", async (partial) => {
    const ctx = context();
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ ...token, scope, ...partial }))
      .mockResolvedValueOnce(Response.json(profile));
    vi.stubGlobal("fetch", fetcher);
    const result = await auth.handleCallback(ctx);
    expect(result.headers.get("location")).toContain("error=");
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(ctx.upsert).not.toHaveBeenCalled();
  });
}
it("does not associate a TikTok token with another creator", async () => {
  const ctx = context();
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(Response.json({ ...token, scope: tiktok }))
      .mockResolvedValueOnce(
        Response.json({
          data: { user: { open_id: "other", username: "other" } },
        })
      )
  );
  await tiktokAuth.handleCallback(ctx);
  expect(ctx.upsert).not.toHaveBeenCalled();
});

it.each([
  true,
  false,
])("tracks granted YouTube analytics access independently of publishing (%s)", async (granted) => {
  const analytics = "https://www.googleapis.com/auth/yt-analytics.readonly";
  const url = new URL(
    await youtubeAuth.getConnectUrl({ includeInsights: true })
  );
  expect(url.searchParams.get("scope")?.split(" ")).toEqual([
    ...youtube.split(" "),
    analytics,
  ]);
  const ctx = context();
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          ...token,
          scope: granted ? `${youtube} ${analytics}` : youtube,
        })
      )
      .mockResolvedValueOnce(Response.json(videoApps[1].profile))
  );
  await youtubeAuth.handleCallback(ctx);
  expect(ctx.upsert).toHaveBeenCalledWith(
    expect.objectContaining({ metadata: { youtubeAnalytics: granted } })
  );
});
