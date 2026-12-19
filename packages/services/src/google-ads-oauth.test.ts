import { createHash } from "node:crypto";
import { Effect, Redacted } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { googleAdsConsent, issueGoogleAdsToken } from "./google-ads-oauth";

const run = Effect.runPromise;
const app = {
  clientId: "ads-client",
  clientSecret: Redacted.make("private-client"),
  developerToken: Redacted.make("private-developer"),
  redirectUri: "https://ads.example.test/callback",
};
const grant = { code: "sample-code", verifier: Redacted.make("v".repeat(43)) };
const credentials = {
  access_token: "private-access",
  token_type: "Bearer",
  expires_in: 3600,
};
const scope = "https://www.googleapis.com/auth/adwords";
const issued = {
  ...credentials,
  scope,
  refresh_token: "private-refresh",
  refresh_token_expires_in: 1800,
};
afterEach(() => {
  vi.restoreAllMocks();
});

it("uses single-scope offline consent with a fresh verifier and state per attempt", async () => {
  const first = await run(googleAdsConsent(app));
  const second = await run(googleAdsConsent(app));
  const url = new URL(first.authorizationUrl);
  expect(url.origin + url.pathname).toBe(
    "https://accounts.google.com/o/oauth2/v2/auth"
  );
  expect(Object.fromEntries(url.searchParams)).toEqual({
    client_id: app.clientId,
    redirect_uri: app.redirectUri,
    response_type: "code",
    scope,
    state: first.state,
    code_challenge: createHash("sha256")
      .update(Redacted.value(first.verifier))
      .digest("base64url"),
    code_challenge_method: "S256",
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "false",
  });
  expect(second.state).not.toBe(first.state);
  expect(Redacted.value(second.verifier)).not.toBe(
    Redacted.value(first.verifier)
  );
});
it.each([
  "http://ads.example.test/callback",
  "https://user@ads.example.test/callback",
  "https://ads.example.test/callback?next=x",
  "https://ads.example.test/callback#x",
])("rejects an unsafe redirect %s", async (redirectUri) => {
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("Unexpected exchange"));
  const invalid = { ...app, redirectUri };
  expect((await run(Effect.flip(googleAdsConsent(invalid)))).reason).toBe(
    "invalid"
  );
  expect(
    (await run(Effect.flip(issueGoogleAdsToken(invalid, grant)))).reason
  ).toBe("invalid");
  expect(fetch).not.toHaveBeenCalled();
});
it("binds the code exchange to the redirect and PKCE verifier and caps access by time-based consent", async () => {
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json(issued));
  const before = Date.now();
  const result = await run(issueGoogleAdsToken(app, grant));
  expect(result.accessExpiresAt).toBe(result.refreshExpiresAt);
  expect(result.accessExpiresAt).toBeGreaterThanOrEqual(before + 1_800_000);
  expect(result.accessExpiresAt).toBeLessThanOrEqual(Date.now() + 1_800_000);
  expect(JSON.stringify(result)).not.toContain("private-");
  const call = fetch.mock.calls[0];
  expect(String(call?.[0])).toBe("https://oauth2.googleapis.com/token");
  expect(call?.[1]).toMatchObject({ method: "POST", redirect: "manual" });
  expect(
    Object.fromEntries(new URLSearchParams(String(call?.[1]?.body)))
  ).toEqual({
    client_id: app.clientId,
    client_secret: "private-client",
    redirect_uri: app.redirectUri,
    grant_type: "authorization_code",
    code: grant.code,
    code_verifier: Redacted.value(grant.verifier),
  });
});
it("preserves and rotates refresh credentials without extending the prior consent", async () => {
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json(credentials))
    .mockResolvedValueOnce(
      Response.json({ ...issued, refresh_token: "rotated" })
    );
  const original = {
    refreshToken: Redacted.make("original"),
    refreshExpiresAt: Date.now() + 120_000,
  };
  const first = await run(issueGoogleAdsToken(app, original));
  expect(first.refreshToken).toBe(original.refreshToken);
  const second = await run(issueGoogleAdsToken(app, first));
  expect(Redacted.value(second.refreshToken)).toBe("rotated");
  expect(second.refreshExpiresAt).toBe(original.refreshExpiresAt);
  expect(
    Object.fromEntries(
      new URLSearchParams(String(fetch.mock.calls[1]?.[1]?.body))
    )
  ).toEqual({
    client_id: app.clientId,
    client_secret: "private-client",
    grant_type: "refresh_token",
    refresh_token: "original",
  });
});
it.each([
  { scope: undefined },
  { scope: scope + " unrelated" },
  { scope: "unrelated" },
  { refresh_token: undefined },
  { expires_in: -1 },
  { token_type: "Basic" },
])("rejects unusable grant %j", async (patch) => {
  vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
    Response.json({ ...issued, ...patch })
  );
  const error = await run(Effect.flip(issueGoogleAdsToken(app, grant)));
  expect(JSON.stringify(error)).not.toContain("private-");
});
it("stops expired refreshes and never retries a refused code", async () => {
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(
      Response.json({ error: "invalid_grant" }, { status: 400 })
    );
  expect(
    (
      await run(
        Effect.flip(
          issueGoogleAdsToken(app, {
            refreshToken: Redacted.make("expired"),
            refreshExpiresAt: Date.now() - 1,
          })
        )
      )
    ).reason
  ).toBe("denied");
  expect(fetch).not.toHaveBeenCalled();
  expect((await run(Effect.flip(issueGoogleAdsToken(app, grant)))).reason).toBe(
    "denied"
  );
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("only enables measurement when both requested scopes survive exchange and refresh", async () => {
  const data = "https://www.googleapis.com/auth/datamanager";
  const link = await run(googleAdsConsent(app, true));
  expect(new URL(link.authorizationUrl).searchParams.get("scope")).toBe(
    scope + " " + data
  );
  const send = vi.spyOn(globalThis, "fetch");
  for (const returned of [
    scope,
    data,
    scope + " " + data + " email",
    scope + " " + scope,
  ]) {
    send.mockResolvedValueOnce(Response.json({ ...issued, scope: returned }));
    expect(
      (
        await run(
          Effect.flip(issueGoogleAdsToken(app, { ...grant, measurement: true }))
        )
      ).reason
    ).toBe("denied");
  }
  send
    .mockResolvedValueOnce(
      Response.json({ ...issued, scope: data + " " + scope })
    )
    .mockResolvedValueOnce(Response.json(credentials))
    .mockResolvedValueOnce(Response.json(issued));
  const saved = await run(
    issueGoogleAdsToken(app, { ...grant, measurement: true })
  );
  expect(saved.measurement).toBe(true);
  const refreshed = await run(issueGoogleAdsToken(app, saved));
  expect(refreshed.measurement).toBe(true);
  expect(
    (await run(Effect.flip(issueGoogleAdsToken(app, refreshed)))).reason
  ).toBe("denied");
});
