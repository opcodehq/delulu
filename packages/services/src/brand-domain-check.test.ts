import { Redacted } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { brandHostname, inspectDomain } from "./brand-domain-check";

const config = {
  target: "edge.platform.test",
  reservedRoots: ["platform.test"],
  zoneId: "a".repeat(32),
  hostnameId: crypto.randomUUID(),
  token: Redacted.make("private"),
};
const hostname = "social.studio.test";
const proof = crypto.randomUUID();
afterEach(() => vi.unstubAllGlobals());
it("normalizes exact DNS names and refuses aliases and platform origins", () => {
  expect(brandHostname("Social.Studio.Test", config)).toBe(hostname);
  for (const invalid of [
    "platform.test",
    "api.platform.test",
    "https://social.studio.test",
    "social.studio.test:443",
    "social.studio.test.",
    "*.studio.test",
    "social..test",
    "social.studio.localhost",
    "127.0.0.1",
    "user@social.studio.test",
    "social.studio.test/path",
    "social.studio.test\n",
    "-bad.studio.test",
    "é.studio.test",
    "studio.test",
  ]) {
    expect(brandHostname(invalid, config)).toBeNull();
  }
});
function simulate(
  options: {
    host?: string;
    tls?: string;
    status?: string;
    route?: string;
    proof?: string;
    duplicate?: boolean;
    failure?: boolean;
  } = {}
) {
  const calls: Request[] = [];
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      calls.push(req);
      const url = new URL(req.url);
      if (url.hostname === "api.cloudflare.com") {
        if (options.failure) {
          return new Response("sensitive", { status: 503 });
        }
        return Response.json({
          success: true,
          result: {
            id: config.hostnameId,
            hostname: options.host ?? hostname,
            status: options.status ?? "active",
            ssl: { status: options.tls ?? "active" },
          },
        });
      }
      const name = url.searchParams.get("name");
      const txt = url.searchParams.get("type") === "TXT";
      const record = {
        name: name + ".",
        type: txt ? 16 : 5,
        data: txt
          ? JSON.stringify(options.proof ?? proof)
          : (options.route ?? config.target) + ".",
      };
      return Response.json({
        Status: 0,
        TC: false,
        Answer:
          options.duplicate && txt
            ? [record, { ...record, data: '"other"' }]
            : [record],
      });
    }
  );
  return calls;
}
it("binds a single TXT challenge and CNAME to the exact Cloudflare record", async () => {
  const calls = simulate();
  expect(await inspectDomain(config, hostname, proof)).toEqual({
    ownership: true,
    routing: true,
    hostnameActive: true,
    certificateActive: true,
  });
  expect(calls).toHaveLength(3);
  for (const request of calls) {
    const url = new URL(request.url);
    expect(request.method).toBe("GET");
    expect(request.redirect).toBe("manual");
    if (url.hostname === "api.cloudflare.com") {
      expect(url.pathname).toBe(
        "/client/v4/zones/" +
          config.zoneId +
          "/custom_hostnames/" +
          config.hostnameId
      );
      expect(request.headers.get("authorization")).toBe("Bearer private");
    } else {
      expect(request.headers.has("authorization")).toBe(false);
      expect(url.origin).toBe("https://cloudflare-dns.com");
      expect(url.searchParams.get("name")).toBe(
        url.searchParams.get("type") === "TXT"
          ? "_delulu." + hostname
          : hostname
      );
    }
  }
});
it("keeps each failed verification gate closed", async () => {
  for (const [change, key] of [
    [{ proof: "old" }, "ownership"],
    [{ duplicate: true }, "ownership"],
    [{ route: "wrong.test" }, "routing"],
    [{ tls: "pending_validation" }, "certificateActive"],
    [{ status: "pending" }, "hostnameActive"],
  ] as const) {
    simulate(change);
    expect((await inspectDomain(config, hostname, proof))[key]).toBe(false);
  }
  for (const change of [{ host: "other.studio.test" }, { failure: true }]) {
    simulate(change);
    await expect(inspectDomain(config, hostname, proof)).rejects.toThrow(
      "Domain check unavailable"
    );
  }
});
