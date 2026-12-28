import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readCredentials } from "./config.js";
import { login } from "./oauth.js";

const ISSUER = "https://api.example.test";
const METADATA = {
  authorization_endpoint: `${ISSUER}/oauth/authorize`,
  token_endpoint: `${ISSUER}/oauth/token`,
  device_authorization_endpoint: `${ISSUER}/oauth/device/authorize`,
};

const DEVICE_START = {
  device_code: "dev_code_123",
  user_code: "ABCD-EFGH",
  verification_uri: "https://app.example.test/oauth/device",
  verification_uri_complete:
    "https://app.example.test/oauth/device?user_code=ABCD-EFGH",
  expires_in: 600,
  interval: 5,
};

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function setupTempHome() {
  const home = await mkdtemp(join(tmpdir(), "delulu-oauth-"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  return home;
}

describe("CLI device login", () => {
  it("recovers from transient network and 5xx poll failures and stores tokens once approved", async () => {
    await setupTempHome();
    vi.useFakeTimers();

    const opened: string[] = [];
    const challenges: unknown[] = [];
    const fetchMock = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json(METADATA))
      .mockResolvedValueOnce(Response.json(DEVICE_START))
      .mockResolvedValueOnce(
        Response.json({ error: "authorization_pending" }, { status: 400 })
      )
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockResolvedValueOnce(
        new Response("<html>Bad Gateway</html>", { status: 502 })
      )
      .mockResolvedValueOnce(
        Response.json({
          access_token: "access_tok_ok",
          refresh_token: "refresh_tok_ok",
          expires_in: 900,
          scope: "posts:read",
        })
      );
    vi.stubGlobal("fetch", fetchMock);

    const pending = login({
      issuer: ISSUER,
      openUrl: (url) => opened.push(url),
      onChallenge: (challenge) => challenges.push(challenge),
    });

    await vi.runAllTimersAsync();
    await expect(pending).resolves.toEqual({ loggedIn: true });

    expect(opened).toEqual([DEVICE_START.verification_uri_complete]);
    expect(challenges).toEqual([
      {
        event: "authorization_required",
        url: DEVICE_START.verification_uri_complete,
        code: "ABCD-EFGH",
        expiresIn: 600,
      },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(6);

    const credentials = await readCredentials();
    expect(credentials).toMatchObject({
      accessToken: "access_tok_ok",
      refreshToken: "refresh_tok_ok",
      issuer: ISSUER,
      clientId: "delulu-cli",
      scope: "posts:read",
    });
  });

  it("backs off on slow_down and completes once approved", async () => {
    await setupTempHome();
    vi.useFakeTimers();

    const pollTimes: number[] = [];
    let pollAttempt = 0;
    const fetchMock = vi.fn<typeof globalThis.fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith("/.well-known/oauth-authorization-server")) {
        return Response.json(METADATA);
      }
      if (url.endsWith("/oauth/device/authorize")) {
        return Response.json(DEVICE_START);
      }
      pollAttempt += 1;
      pollTimes.push(Date.now());
      if (pollAttempt === 1) {
        return Response.json({ error: "slow_down" }, { status: 400 });
      }
      return Response.json({
        access_token: "access_after_slow_down",
        refresh_token: "refresh_after_slow_down",
        expires_in: 900,
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const pending = login({
      issuer: ISSUER,
      openUrl: () => undefined,
    });
    await vi.runAllTimersAsync();
    await expect(pending).resolves.toEqual({ loggedIn: true });

    expect(pollTimes).toHaveLength(2);
    expect(pollTimes[1]! - pollTimes[0]!).toBe(10_000);
  });

  it("fails immediately on terminal OAuth errors without retrying", async () => {
    await setupTempHome();
    vi.useFakeTimers();

    const fetchMock = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json(METADATA))
      .mockResolvedValueOnce(Response.json(DEVICE_START))
      .mockResolvedValueOnce(
        Response.json(
          {
            error: "access_denied",
            error_description: "The user denied this authorization request",
          },
          { status: 400 }
        )
      );
    vi.stubGlobal("fetch", fetchMock);

    const pending = login({
      issuer: ISSUER,
      openUrl: () => undefined,
    });
    const assertion = expect(pending).rejects.toThrow(
      "The user denied this authorization request"
    );
    await vi.runAllTimersAsync();
    await assertion;
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("honors numeric and HTTP-date Retry-After delays without shortening them", async () => {
    await setupTempHome();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-28T00:00:00.000Z"));

    const pollTimes: number[] = [];
    let pollAttempt = 0;
    const fetchMock = vi.fn<typeof globalThis.fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith("/.well-known/oauth-authorization-server")) {
        return Response.json(METADATA);
      }
      if (url.endsWith("/oauth/device/authorize")) {
        return Response.json(DEVICE_START);
      }
      pollAttempt += 1;
      pollTimes.push(Date.now());
      if (pollAttempt === 1) {
        return new Response(null, {
          status: 429,
          headers: { "retry-after": "120" },
        });
      }
      if (pollAttempt === 2) {
        return new Response(null, {
          status: 429,
          headers: {
            "retry-after": new Date(Date.now() + 45_000).toUTCString(),
          },
        });
      }
      return Response.json({
        access_token: "access_after_retry_after",
        refresh_token: "refresh_after_retry_after",
        expires_in: 900,
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const pending = login({
      issuer: ISSUER,
      openUrl: () => undefined,
    });
    await vi.runAllTimersAsync();
    await expect(pending).resolves.toEqual({ loggedIn: true });

    expect(pollTimes).toHaveLength(3);
    expect(pollTimes[1]! - pollTimes[0]!).toBe(120_000);
    expect(pollTimes[2]! - pollTimes[1]!).toBe(45_000);
  });

  it("fails immediately when HTTP 429 carries a terminal OAuth error", async () => {
    await setupTempHome();
    vi.useFakeTimers();

    const fetchMock = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json(METADATA))
      .mockResolvedValueOnce(Response.json(DEVICE_START))
      .mockResolvedValueOnce(
        Response.json(
          {
            error: "access_denied",
            error_description: "The user denied this authorization request",
          },
          { status: 429 }
        )
      );
    vi.stubGlobal("fetch", fetchMock);

    const pending = login({
      issuer: ISSUER,
      openUrl: () => undefined,
    });
    const assertion = expect(pending).rejects.toThrow(
      "The user denied this authorization request"
    );
    await vi.runAllTimersAsync();
    await assertion;
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("fails after sustained consecutive network failures instead of hanging until expiration", async () => {
    await setupTempHome();
    vi.useFakeTimers();

    const fetchMock = vi.fn<typeof globalThis.fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith("/.well-known/oauth-authorization-server")) {
        return Response.json(METADATA);
      }
      if (url.endsWith("/oauth/device/authorize")) {
        return Response.json(DEVICE_START);
      }
      throw new TypeError("fetch failed");
    });
    vi.stubGlobal("fetch", fetchMock);

    const pending = login({
      issuer: ISSUER,
      openUrl: () => undefined,
    });
    const assertion = expect(pending).rejects.toThrow("fetch failed");
    await vi.runAllTimersAsync();
    await assertion;
    // 2 setup requests + 8 consecutive failed polls
    expect(fetchMock).toHaveBeenCalledTimes(10);
  });
});
