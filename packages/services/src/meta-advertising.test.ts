import { createHmac } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { Effect, Redacted } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import {
  exchangeCode,
  inspectUserToken,
  metaAccounts,
} from "./meta-advertising";

const app = {
  appId: "123",
  secret: Redacted.make("test-secret"),
  redirectUri: "https://example.test/callback",
};
const token = Redacted.make("test-token");
const run = Effect.runPromise;
afterEach(() => {
  vi.restoreAllMocks();
});

it("exchanges the code in the request body and signs account reads over HTTP", async () => {
  const calls: {
    method: string | undefined;
    url: URL;
    authorization: string | undefined;
    body: string;
  }[] = [];
  const now = Math.floor(Date.now() / 1000);
  const replies = [
    { access_token: "test-token" },
    {
      data: {
        app_id: "123",
        user_id: "42",
        type: "USER",
        is_valid: true,
        scopes: ["ads_read"],
        expires_at: now + 600,
        data_access_expires_at: now + 300,
      },
    },
    {
      data: [],
      paging: {
        next: "https://example.invalid/private",
        cursors: { after: "a+b=" },
      },
    },
    { data: [] },
  ];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) {
      body += chunk;
    }
    calls.push({
      method: req.method,
      url: new URL(req.url!, "https://graph.facebook.com"),
      authorization: req.headers.authorization,
      body,
    });
    res.end(JSON.stringify(replies.shift()));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("Missing loopback address");
    }
    const send = globalThis.fetch;
    const transport = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((input, init) => {
        const url = new URL(String(input));
        if (url.origin !== "https://graph.facebook.com") {
          throw new Error("Unexpected host");
        }
        return send(
          "http://127.0.0.1:" + address.port + url.pathname + url.search,
          init
        );
      });
    const issued = await run(exchangeCode(app, "code&value"));
    expect(await run(inspectUserToken(app, issued))).toEqual({
      subject: "42",
      expiresAt: (now + 300) * 1000,
    });
    const accounts = await run(metaAccounts(app, issued));
    const first = await run(accounts.list());
    expect(await run(accounts.list(first.next))).toEqual({
      accounts: [],
      next: undefined,
    });
    expect(calls.map((c) => c.url.pathname)).toEqual([
      "/v25.0/oauth/access_token",
      "/v25.0/debug_token",
      "/v25.0/me/adaccounts",
      "/v25.0/me/adaccounts",
    ]);
    expect(calls[0]?.method).toBe("POST");
    expect(calls[0]?.url.search).toBe("");
    expect(Object.fromEntries(new URLSearchParams(calls[0]?.body))).toEqual({
      client_id: "123",
      client_secret: "test-secret",
      redirect_uri: app.redirectUri,
      code: "code&value",
    });
    expect(calls[1]?.authorization).toBe("Bearer 123|test-secret");
    expect(calls[1]?.url.searchParams.get("input_token")).toBe("test-token");
    for (const call of calls.slice(2)) {
      expect(call.authorization).toBe("Bearer test-token");
      expect(call.url.searchParams.get("appsecret_proof")).toBe(
        createHmac("sha256", "test-secret").update("test-token").digest("hex")
      );
      expect(call.url.href).not.toContain("test-token");
    }
    expect(calls[3]?.url.searchParams.get("after")).toBe("a+b=");
    for (const [, init] of transport.mock.calls) {
      expect(init?.redirect).toBe("manual");
    }
  } finally {
    server.close();
    server.closeAllConnections();
    await once(server, "close");
  }
});

it.each([
  401, 403, 429, 503, 200,
])("limits and redacts provider failures for HTTP %i", async (status) => {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(
    Response.json(
      {
        access_token: "private-value",
        padding: status === 200 ? "x".repeat(524_288) : "",
      },
      { status }
    )
  );
  const failure = await run(exchangeCode(app, "code").pipe(Effect.flip));
  expect(failure.reason).toBe(
    status === 401 || status === 403 ? "denied" : "unavailable"
  );
  expect(JSON.stringify(failure)).not.toContain("private-value");
});

it.each([
  undefined,
  "same",
])("rejects missing or stalled continuation %s", async (after) => {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(
    Response.json({ data: [], paging: { next: "ignored", cursors: { after } } })
  );
  const accounts = await run(metaAccounts(app, token));
  expect(await run(accounts.list("same").pipe(Effect.flip))).toMatchObject({
    reason: "invalid",
  });
});
