import { afterEach, expect, it, vi } from "vitest";
import { createGoogleAdsClient, googleAdsConsent } from "./google-ads.js";
import { createMetaConsentClient, metaConsent } from "./meta-consent.js";
import { memoryStorage } from "./storage-fixture.js";

afterEach(() => vi.unstubAllGlobals());
const context = {
  workspaceId: "workspace",
  userId: "user",
  sessionId: "session",
};
const config = {
  baseUrl: "https://api.example.test",
  getToken: () => "session",
};
function connection(provider: "meta" | "google") {
  const storage = memoryStorage();
  const key =
    provider + "-ads:" + JSON.stringify(["workspace", "user", "session"]);
  const pending = {
    attemptId: crypto.randomUUID(),
    state: "s".repeat(43),
    proof: "p".repeat(43),
    submitted: true,
  };
  storage.setItem(key, JSON.stringify(pending));
  return { storage, key, pending };
}

it("retains the proof when a completion has no matching local selection", async () => {
  const { storage, key, pending } = connection("meta");
  const receipt = { completionId: crypto.randomUUID(), accountIds: ["act_42"] };
  vi.stubGlobal("fetch", async () =>
    Response.json({ phase: "completed", receipt })
  );
  const tab = metaConsent(createMetaConsentClient(config), context, storage);
  await expect(tab.recover()).rejects.toThrow("selection");
  expect(JSON.parse(storage.getItem(key)!)).toEqual(pending);
  storage.setItem(key, JSON.stringify({ ...pending, selection: receipt }));
  await expect(tab.recover()).resolves.toEqual({ phase: "completed", receipt });
  expect(storage.length).toBe(0);
});

it("does not resume a retired Meta attempt after receiving its status", async () => {
  const { storage, key } = connection("meta");
  const endpoints: string[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = new Request(input).url;
    endpoints.push(url);
    storage.removeItem(key);
    return Response.json({ phase: "received" });
  });
  const tab = metaConsent(createMetaConsentClient(config), context, storage);
  await expect(tab.recover()).rejects.toThrow();
  expect(endpoints).toEqual([
    "https://api.example.test/v1/workspaces/workspace/advertising/meta/status",
  ]);
});

it.each([
  "accounts",
  "roots",
  "inspect",
  "clients",
] as const)("discards late %s after replacement", async (operation) => {
  const { storage, key, pending } = connection(
    operation === "accounts" ? "meta" : "google"
  );
  const replacement = { ...pending, attemptId: crypto.randomUUID() };
  const account = {
    customerId: "1234567890",
    loginCustomerId: null,
    name: "Example",
    currency: "USD",
    timeZone: "UTC",
    testAccount: true,
    manager: false,
    status: "ENABLED",
  };
  const pages = {
    accounts: { accounts: [], nextCursor: null },
    roots: [account.customerId],
    inspect: account,
    clients: { accounts: [], nextCursor: null },
  };
  let replace = false;
  vi.stubGlobal("fetch", async () => {
    if (replace) {
      storage.setItem(key, JSON.stringify(replacement));
    }
    return Response.json(pages[operation]);
  });
  const google = googleAdsConsent(
    createGoogleAdsClient(config),
    context,
    storage
  );
  const meta = metaConsent(createMetaConsentClient(config), context, storage);
  const read = () =>
    operation === "accounts"
      ? meta.accounts()
      : google[operation](account.customerId);
  await expect(read()).resolves.toEqual(pages[operation]);
  replace = true;
  await expect(read()).rejects.toThrow("connection changed");
  expect(JSON.parse(storage.getItem(key)!)).toEqual(replacement);
});

it("binds discovery to the inspected Google manager and rejects ambiguous rows", async () => {
  const { storage } = connection("google");
  const tab = googleAdsConsent(createGoogleAdsClient(config), context, storage);
  const client = {
    customerId: "22",
    loginCustomerId: "11",
    level: "1",
    name: "Example",
    currency: "USD",
    timeZone: "UTC",
    testAccount: true,
    manager: false,
    status: "ENABLED",
  };
  let response: unknown = client;
  vi.stubGlobal("fetch", async () => Response.json(response));
  await expect(tab.inspect("11")).rejects.toThrow("Unexpected customer");
  for (const accounts of [
    [{ ...client, loginCustomerId: null }],
    [{ ...client, loginCustomerId: "33" }],
    [{ ...client, customerId: "11" }],
    [client, client],
  ]) {
    response = { accounts, nextCursor: null };
    await expect(tab.clients("11", "after")).rejects.toThrow(
      "Unexpected manager"
    );
  }
  response = { accounts: [client], nextCursor: null };
  await expect(tab.clients("11")).resolves.toEqual(response);
});
