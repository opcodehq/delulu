// @vitest-environment node
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { expect, it, vi } from "vitest";
import { config } from "../middleware";

it.each([
  "/mcp",
  "/mcp/",
  "/.well-known/oauth-protected-resource/mcp",
  "/.well-known/oauth-authorization-server",
])("keeps %s independent of browser session rewrites", (path) => {
  expect(
    unstable_doesMiddlewareMatch({
      config,
      url: "http://127.0.0.1:4691" + path + "?a=1",
    })
  ).toBe(false);
});

it.each([
  "/",
  "/mcp-other",
  "/mcp/other",
  "/.well-known/oauth-protected-resource/other",
  "/oauth/consent",
  "/api/accounts",
])("still routes %s through browser middleware", (path) => {
  expect(
    unstable_doesMiddlewareMatch({ config, url: "https://app.test" + path })
  ).toBe(true);
});

it("uses the same runtime API for both discovery endpoints and avoids caching outages", async () => {
  vi.stubEnv("DELULU_API_URL", "https://issuer.test/");
  vi.stubEnv("NEXT_PUBLIC_API_URL", "https://build.test");
  const upstream = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ issuer: "https://issuer.test" }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }));
  vi.stubGlobal("fetch", upstream);
  try {
    const metadata = await import(
      "../app/.well-known/oauth-protected-resource/mcp/route"
    );
    const auth = await import(
      "../app/.well-known/oauth-authorization-server/route"
    );
    const discovery = await metadata.GET(
      new Request("https://app.test/.well-known/oauth-protected-resource/mcp")
    );
    expect(await discovery.json()).toMatchObject({
      authorization_servers: ["https://issuer.test"],
    });
    const success = await auth.GET();
    expect(upstream.mock.calls[0]?.[0]).toBe(
      "https://issuer.test/.well-known/oauth-authorization-server"
    );
    expect(success.status).toBe(200);
    expect(success.headers.get("cache-control")).toContain("max-age=3600");
    upstream.mockRejectedValueOnce(new Error("offline"));
    const failure = await auth.GET();
    expect(failure.status).toBe(503);
    expect(failure.headers.get("cache-control")).toBe("no-store");
    const offline = await auth.GET();
    expect(offline.status).toBe(503);
    expect(offline.headers.get("cache-control")).toBe("no-store");
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});
