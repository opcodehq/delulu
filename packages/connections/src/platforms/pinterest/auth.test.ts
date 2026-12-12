import { Effect } from "effect";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { pinterestAuth } from "./auth";

const scopes = "user_accounts:read,boards:read,pins:read,pins:write";
const token = {
  access_token: "access",
  refresh_token: "refresh",
  expires_in: 1200,
  scope: scopes,
};
const ctx = () => ({
  code: "authorization",
  error: null,
  errorReason: null,
  userId: "user",
  upsert: vi.fn().mockResolvedValue({ status: "created" }),
  temporaryStore: { get: vi.fn(), put: vi.fn(), delete: vi.fn() },
});
const refresh = () =>
  Effect.runPromise(
    pinterestAuth.refreshToken!({
      socialProviderId: "pin",
      refreshToken: "old",
    })
  );
beforeEach(() => {
  vi.stubEnv("PINTEREST_CLIENT_ID", "client");
  vi.stubEnv("PINTEREST_CLIENT_SECRET", "secret");
  vi.stubEnv("PINTEREST_CALLBACK_URL", "https://app.example.test/auth");
  vi.spyOn(Date, "now").mockReturnValue(1000);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
it("requests account, board and Pin access and authenticates token exchange", async () => {
  const url = new URL(await pinterestAuth.getConnectUrl());
  expect(url.searchParams.get("scope")).toBe(scopes);
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json(token))
    .mockResolvedValueOnce(Response.json({ username: "creator" }));
  vi.stubGlobal("fetch", fetcher);
  const context = ctx();
  await pinterestAuth.handleCallback(context);
  const request = fetcher.mock.calls[0][1];
  expect(new Headers(request.headers).get("authorization")).toBe(
    "Basic " + btoa("client:secret")
  );
  expect(new URLSearchParams(request.body).has("client_secret")).toBe(false);
  expect(context.upsert).toHaveBeenCalledWith(
    expect.objectContaining({ profileId: "creator", expiresIn: 1_201_000 })
  );
});
it.each([
  { refresh_token: "" },
  { access_token: "" },
  { expires_in: -1 },
  { scope: "boards:read,pins:write" },
])("rejects unusable consent before requesting the account %j", async (partial) => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ ...token, ...partial }))
    .mockResolvedValueOnce(Response.json({ username: "creator" }));
  vi.stubGlobal("fetch", fetcher);
  const context = ctx();
  expect(
    (await pinterestAuth.handleCallback(context)).headers.get("location")
  ).toContain("error=");
  expect(fetcher).toHaveBeenCalledOnce();
  expect(context.upsert).not.toHaveBeenCalled();
});
it("keeps a rotated refresh token and the provider expiry", async () => {
  const fetcher = vi.fn().mockResolvedValue(Response.json(token));
  vi.stubGlobal("fetch", fetcher);
  expect(await refresh()).toEqual({
    accessToken: "access",
    refreshToken: "refresh",
    expiresIn: 1_201_000,
  });
  const request = fetcher.mock.calls[0][1];
  expect(new Headers(request.headers).get("authorization")).toBe(
    "Basic " + btoa("client:secret")
  );
  expect(new URLSearchParams(request.body).get("refresh_token")).toBe("old");
});
it.each([
  400, 401, 403, 429, 503,
])("distinguishes lost credentials from a temporary refresh failure (%s)", async (status) => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(new Response(null, { status }))
  );
  await expect(refresh()).rejects.toMatchObject({ retryable: status >= 429 });
});

it.each([
  ["PINTEREST_CLIENT_ID", ""],
  ["PINTEREST_CLIENT_SECRET", " "],
  ["PINTEREST_CALLBACK_URL", "invalid"],
  ["PINTEREST_CALLBACK_URL", "http://example.org/callback"],
  ["PINTEREST_CALLBACK_URL", "https://user@example.org/callback"],
  ["PINTEREST_CALLBACK_URL", "https://example.org/#fragment"],
])("rejects an unusable %s before redirecting", (key, value) => {
  vi.stubEnv(key, value);
  expect(() => pinterestAuth.getConnectUrl()).toThrow();
});
