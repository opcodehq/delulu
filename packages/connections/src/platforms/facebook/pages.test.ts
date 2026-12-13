import { makeTokenCipher } from "@delulu/core";
import { afterEach, expect, it, vi } from "vitest";
import {
  connectFacebookTarget,
  discoverFacebookPages,
  listStoredFacebookPages,
  storeFacebookPages,
} from "./pages";

afterEach(() => vi.unstubAllGlobals());
it("rejects incomplete pagination without requesting an untrusted URL", async () => {
  const request = vi.fn().mockImplementation(async () =>
    Response.json({
      data: [],
      paging: {
        next: "https://other.example",
        cursors: { after: "repeated" },
      },
    })
  );
  vi.stubGlobal("fetch", request);
  await expect(discoverFacebookPages("token")).rejects.toThrow("Incomplete");
  expect(request).toHaveBeenCalledTimes(2);
  expect(
    request.mock.calls.every(
      ([url]) => new URL(url).origin === "https://graph.facebook.com"
    )
  ).toBe(true);
});
it("keeps Page tokens encrypted and retries interrupted persistence without accepting another principal", async () => {
  const cache = new Map<string, string>();
  const scope = {
    userId: "alice",
    cipher: makeTokenCipher("test-page-key"),
    temporaryStore: {
      get: async (key: string) => cache.get(key) ?? null,
      put: async (key: string, value: string) => {
        cache.set(key, value);
      },
      delete: async (key: string) => {
        cache.delete(key);
      },
    },
  };
  const selectionId = await storeFacebookPages({
    ...scope,
    targets: {
      state: "signed",
      pages: [
        {
          id: "123",
          name: "Bakery",
          access_token: "private-token",
          tasks: ["CREATE_CONTENT"],
        },
      ],
    },
  });
  expect([...cache.values()].join("")).not.toContain("private-token");
  const input = { ...scope, selectionId, state: "signed" };
  await expect(
    listStoredFacebookPages({ ...input, userId: "bob" })
  ).rejects.toThrow();
  const upsert = vi
    .fn()
    .mockRejectedValueOnce(new Error("retry"))
    .mockResolvedValueOnce({ status: "updated" });
  const connect = () =>
    connectFacebookTarget({ ...input, targetId: "123", upsert });
  await expect(connect()).rejects.toThrow("retry");
  await expect(connect()).resolves.toMatchObject({
    name: "Bakery",
    status: "updated",
  });
  expect(upsert).toHaveBeenLastCalledWith(
    expect.objectContaining({ accessToken: "private-token", profileId: "123" })
  );
  expect(cache.size).toBe(0);
});

it("requests the Page feed permissions for publishing and keeps reporting optional", async () => {
  const { facebookAuth } = await import("./auth");
  for (const includeInsights of [false, true]) {
    const url = new URL(await facebookAuth.getConnectUrl({ includeInsights }));
    const scopes = url.searchParams.get("scope")?.split(",") ?? [];
    expect(scopes).toEqual(
      expect.arrayContaining(["pages_read_engagement", "pages_manage_posts"])
    );
    expect(scopes.includes("read_insights")).toBe(includeInsights);
    expect(new Set(scopes).size).toBe(scopes.length);
  }
});
