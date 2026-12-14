import { afterEach, expect, it, vi } from "vitest";
import { createGoogleAdsClient, googleAdsConsent } from "./google-ads.js";

const redirectUri = "https://app.example.test/google";
const ads = "https://www.googleapis.com/auth/adwords";
const measurementScope = ads + " https://www.googleapis.com/auth/datamanager";
afterEach(() => vi.unstubAllGlobals());

it.each([
  { requested: true, scope: measurementScope, valid: true },
  { requested: false, scope: ads, valid: true },
  { requested: false, scope: measurementScope, valid: false },
  { requested: true, scope: ads, valid: false },
])("preserves the requested Google measurement permission %j", async ({
  requested,
  scope,
  valid,
}) => {
  const values = new Map<string, string>();
  const storage: Storage = {
    get length() {
      return values.size;
    },
    key: (index) => Array.from(values.keys())[index] ?? null,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
    clear: () => values.clear(),
  };
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    scope,
    redirect_uri: redirectUri,
    client_id: "ads",
    response_type: "code",
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "false",
    code_challenge_method: "S256",
    code_challenge: "c".repeat(43),
    state: "s".repeat(43),
  }).toString();
  let posted: unknown;
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      if (!request.url.endsWith("/advertising/google/start")) {
        throw new Error("Unexpected request");
      }
      posted = await request.json();
      return Response.json({
        attemptId: crypto.randomUUID(),
        proof: "p".repeat(43),
        url: url.href,
        expiresAt: "2027-01-01T00:00:00Z",
      });
    }
  );
  const client = createGoogleAdsClient({
    baseUrl: "https://api.example.test",
    getToken: () => "session",
  });
  const consent = googleAdsConsent(
    client,
    { workspaceId: "workspace", sessionId: "session", userId: "user" },
    storage
  );
  const start = consent.start(
    redirectUri,
    requested ? { measurement: true } : undefined
  );
  if (valid) {
    await expect(start).resolves.toBe(url.href);
  } else {
    await expect(start).rejects.toThrow(
      "Invalid Google Ads authorization link"
    );
  }
  expect(posted).toEqual(requested ? { measurement: true } : {});
  expect(values.size).toBe(valid ? 1 : 0);
});
