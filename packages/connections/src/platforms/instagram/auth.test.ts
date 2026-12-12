import { afterEach, expect, it, vi } from "vitest";
import { instagramAuth } from "./auth";

afterEach(() => vi.unstubAllGlobals());
it.each([
  false,
  true,
])("requests only the selected Instagram scopes with insights=%s", async (includeInsights) => {
  for (const includeAutomations of [undefined, false, true]) {
    const url = new URL(
      await instagramAuth.getConnectUrl({
        state: "state",
        includeInsights,
        includeAutomations,
      })
    );
    expect(url.searchParams.get("scope")?.split(",").sort()).toEqual(
      [
        "instagram_business_basic",
        "instagram_business_content_publish",
        ...(includeInsights ? ["instagram_business_manage_insights"] : []),
        ...(includeAutomations
          ? [
              "instagram_business_manage_comments",
              "instagram_business_manage_messages",
            ]
          : []),
      ].sort()
    );
  }
});
it.each([
  false,
  true,
])("subscribes only after explicit permission and successful persistence (%s)", async (includeAutomations) => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ access_token: "short" }))
    .mockResolvedValueOnce(
      Response.json({ access_token: "long", expires_in: 100 })
    )
    .mockResolvedValueOnce(Response.json({ user_id: "ig", username: "name" }))
    .mockResolvedValueOnce(Response.json({ success: true }));
  vi.stubGlobal("fetch", request);
  const upsert = vi.fn(async () => ({ status: "created" as const }));
  await instagramAuth.handleCallback({
    code: "test",
    error: null,
    errorReason: null,
    userId: "user",
    includeAutomations,
    upsert,
    temporaryStore: {
      get: async () => null,
      put: async () => undefined,
      delete: async () => undefined,
    },
  });
  expect(upsert).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledTimes(includeAutomations ? 4 : 3);
  if (includeAutomations) {
    expect(request.mock.calls[3]?.[0]).toContain("/subscribed_apps");
  }
});
