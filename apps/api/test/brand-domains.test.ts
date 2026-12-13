import { BrandDomainApi } from "@delulu/contracts/brand-domains";
import { proposalDatabase } from "@delulu/db/testing/proposal";
import { AgencyService, IdentityService } from "@delulu/services";
import { resolveDomain } from "@delulu/services/private-brand-domains";
import { Effect, Layer, Redacted } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { SqlClient } from "effect/sql";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { brandDomainHandlers } from "../src/brand-domain-handlers";
import { serveBrandDomain } from "../src/brand-ingress";
import { integrationMaintenance } from "../src/maintenance";
import { advertisingBase, subjects } from "./advertising-fixture";

const { pg, create, drop } = proposalDatabase("brand-domains");
const base = advertisingBase(pg);
const signInPattern = /href="(\/sign-in\/[a-f0-9]+)"/;
const hostname = "app.studio.test";
const hostnameId = crypto.randomUUID();
const operator = {
  hostnameIds: new Map([[hostname, hostnameId]]),
  target: "edge.platform.test",
  zoneId: "a".repeat(32),
  reservedRoots: ["platform.test"],
  token: Redacted.make("private-cloudflare-token"),
};
const { handler, dispose } = HttpRouter.toWebHandler(
  HttpApiBuilder.layer(BrandDomainApi).pipe(
    Layer.provide(brandDomainHandlers(operator)),
    Layer.provideMerge(base),
    Layer.provide(HttpServer.layerServices)
  )
);
const createAgency = (name: string, sub: string) =>
  Effect.gen(function* () {
    const user = yield* (yield* IdentityService).resolve({
      sub,
    });
    const agency = yield* AgencyService;
    const owner = {
      userId: user.user.id,
      credential: "session",
      scopes: "full",
    } as const;
    const created = yield* agency.create(owner, { name });
    yield* agency.patchBrand(owner, created.id, {
      displayName: name,
      accentColor: "#123456",
      expectedRevision: 1,
      published: true,
    });
    return created.id;
  });
let agencyId: string;
beforeAll(async () => {
  await Effect.runPromise(create);
  agencyId = await Effect.runPromise(
    createAgency("Studio", subjects.owner).pipe(Effect.provide(base))
  );
});
afterAll(async () => {
  await dispose();
  await Effect.runPromise(drop.pipe(Effect.provide(pg)));
});
afterEach(() => vi.restoreAllMocks());
const call = (operation: string, body: unknown, token = "owner") =>
  handler(
    new Request(
      "https://api.test/v1/agencies/" +
        agencyId +
        "/brand/domains/" +
        operation,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(token ? { authorization: "Bearer " + token } : {}),
        },
        body: JSON.stringify(body),
      }
    )
  );
const resolve = () =>
  Effect.runPromise(resolveDomain(hostname, operator).pipe(Effect.provide(pg)));

it("protects domain enrollment and uses only operator-configured checks", async () => {
  const send = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("unexpected request"));
  expect((await call("claim", { hostname }, "")).status).toBe(401);
  expect((await call("claim", { hostname }, "stranger")).status).toBe(403);
  expect((await call("claim", { hostname: "app.platform.test" })).status).toBe(
    422
  );
  const response = await call("claim", { hostname });
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const claim = (await response.json()) as { id: string; proof: string };
  expect(claim).toMatchObject({
    hostname,
    txtName: "_delulu." + hostname,
    cnameTarget: operator.target,
    verifiedUntil: null,
  });
  const id = { id: claim.id };
  expect((await call("list", {}, "stranger")).status).toBe(403);
  const list = await call("list", {});
  expect(list.headers.get("cache-control")).toBe("no-store");
  expect(await list.json()).toEqual({
    agencyId,
    items: [claim],
    nextCursor: null,
  });
  expect(
    (await call("refresh", { ...id, hostnameId, ownership: true })).status
  ).toBe(400);
  expect((await call("refresh", id, "stranger")).status).toBe(403);
  expect((await call("status", id, "stranger")).status).toBe(403);
  expect(send).not.toHaveBeenCalled();
  send.mockImplementation(async (input) => {
    const url = new URL(String(input));
    if (url.hostname === "api.cloudflare.com") {
      return Response.json({
        success: true,
        result: {
          id: hostnameId,
          hostname,
          status: "active",
          ssl: { status: "active" },
        },
      });
    }
    const txt = url.searchParams.get("type") === "TXT";
    return Response.json({
      Status: 0,
      TC: false,
      Answer: [
        {
          type: txt ? 16 : 5,
          name: url.searchParams.get("name"),
          data: txt ? JSON.stringify(claim.proof) : operator.target,
        },
      ],
    });
  });
  const checked = await call("refresh", id);
  expect(checked.status).toBe(200);
  const text = await checked.text();
  expect(text).not.toContain("private-cloudflare-token");
  expect(text).not.toContain(hostnameId);
  expect(JSON.parse(text)).toMatchObject({
    ownership: true,
    routing: true,
    hostnameActive: true,
    certificateActive: true,
    verifiedUntil: expect.any(String),
  });
  expect(await resolve()).toMatchObject({ claimId: id.id });
  expect(send).toHaveBeenCalledTimes(3);
  send.mockClear();
  const options = {
    BRAND_DOMAIN_RECHECKS: JSON.stringify({
      hostnameIds: { [hostname]: hostnameId },
      target: operator.target,
      zoneId: operator.zoneId,
      reservedRoots: operator.reservedRoots,
    }),
    BRAND_DOMAIN_READ_TOKEN: "private-cloudflare-token",
  };
  await Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const due = sql`UPDATE brand_domain_claims SET recheck_at=now() WHERE id=${claim.id}`;
      yield* due;
      yield* integrationMaintenance({});
      yield* integrationMaintenance({
        BRAND_DOMAIN_RECHECKS: options.BRAND_DOMAIN_RECHECKS,
      });
      expect(send).not.toHaveBeenCalled();
      yield* integrationMaintenance(options);
      expect(send).toHaveBeenCalledTimes(3);
      yield* due;
      yield* integrationMaintenance(options);
      expect(send).toHaveBeenCalledTimes(3);
    }).pipe(Effect.provide(base))
  );
  const visit = (path: string, init?: RequestInit) =>
    serveBrandDomain(
      new Request("https://" + hostname + path, init),
      {
        APP_BASE_URL: "https://app.platform.test",
        BRAND_DOMAIN_RECHECKS: options.BRAND_DOMAIN_RECHECKS,
      },
      pg
    );
  const page = await visit("/", { headers: { cookie: "session=ignored" } });
  expect(page.status).toBe(200);
  expect(page.headers.get("cache-control")).toBe("no-store");
  expect(page.headers.has("set-cookie")).toBe(false);
  const markup = await page.text();
  expect(markup).toContain("Welcome to Studio");
  for (const secret of [
    claim.proof,
    claim.id,
    hostnameId,
    "private-cloudflare-token",
  ]) {
    expect(markup).not.toContain(secret);
  }
  const link = markup.match(signInPattern)?.[1];
  expect(link).toBeTruthy();
  const login = await visit(link!);
  expect(login.status).toBe(303);
  expect(login.headers.get("location")).toBe(
    "https://app.platform.test/b/" + (await resolve())!.publicSlug + "/sign-in"
  );
  expect(login.headers.get("cache-control")).toBe("no-store");
  expect((await visit(link! + "?returnTo=https://other.test")).status).toBe(
    404
  );
  expect((await visit("/internal/jobs")).status).toBe(404);
  expect((await visit("/", { method: "POST" })).status).toBe(405);
  expect(
    (await visit("/", { headers: { host: "other.studio.test" } })).status
  ).toBe(404);
  expect(
    (await visit("/", { headers: { "x-forwarded-host": "other.studio.test" } }))
      .status
  ).toBe(404);
  await Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE brands SET revision=revision+1,display_name='New Studio' WHERE agency_id=${agencyId}`;
    }).pipe(Effect.provide(pg))
  );
  expect((await visit(link!)).status).toBe(404);
  const updated = await (await visit("/")).text();
  expect(updated).toContain("Welcome to New Studio");
  const current = updated.match(signInPattern)?.[1];
  expect(current).toBeTruthy();
  expect((await call("revoke", id)).status).toBe(400);
  expect(
    (await call("revoke", { ...id, action: "REVOKE_DOMAIN" }, "stranger"))
      .status
  ).toBe(403);
  expect(await resolve()).toMatchObject({ claimId: id.id });
  const revoke = () => call("revoke", { ...id, action: "REVOKE_DOMAIN" });
  expect(await (await revoke()).json()).toEqual(await (await revoke()).json());
  expect(await resolve()).toBeNull();
  expect((await visit("/")).status).toBe(404);
  expect((await visit(current!)).status).toBe(404);
  expect((await call("refresh", id)).status).toBe(404);
  expect(await (await call("status", id)).json()).toMatchObject({
    revokedAt: expect.any(String),
    verifiedUntil: null,
  });
  expect(send).toHaveBeenCalledTimes(3);
  expect(await (await call("list", {})).json()).toEqual({
    agencyId,
    items: [],
    nextCursor: null,
  });
  expect((await call("list", { after: claim.id })).status).toBe(404);
  for (let i = 0; i < 11; i++) {
    expect(
      (await call("claim", { hostname: "app" + i + ".studio.test" })).status
    ).toBe(200);
  }
  const first = (await (await call("list", {})).json()) as {
    items: { id: string }[];
    nextCursor: string;
  };
  expect(first.items).toHaveLength(10);
  expect(first.nextCursor).toBe(first.items.at(-1)?.id);
  const second = (await (
    await call("list", { after: first.nextCursor })
  ).json()) as typeof first;
  expect(second.items).toHaveLength(1);
  expect(second.nextCursor).toBeNull();
  expect(
    new Set([...first.items, ...second.items].map((item) => item.id)).size
  ).toBe(11);
  expect(send).toHaveBeenCalledTimes(3);
});

it("isolates concurrent hosts and rejects links from before a transfer", async () => {
  const north = "app.north.test";
  const south = "app.south.test";
  const hostnameIds = {
    [north]: crypto.randomUUID(),
    [south]: crypto.randomUUID(),
  };
  const env = {
    APP_BASE_URL: "https://app.platform.test",
    BRAND_DOMAIN_RECHECKS: JSON.stringify({
      target: operator.target,
      zoneId: operator.zoneId,
      reservedRoots: operator.reservedRoots,
      hostnameIds,
    }),
  };
  const visit = (host: string, path = "/") =>
    serveBrandDomain(new Request("https://" + host + path), env, pg);
  const bind = (host: keyof typeof hostnameIds, agency: string) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO brand_domain_claims(id,brand_id,hostname,proof,routing_target,zone_id,provider_id,
      ownership,routing,hostname_active,certificate_active,checked_at,verified_until)
      SELECT ${crypto.randomUUID()},id,${host},${crypto.randomUUID()},${operator.target},${operator.zoneId},${hostnameIds[host]},
      true,true,true,true,now(),now()+interval '5 minutes' FROM brands WHERE agency_id=${agency}`;
    });
  const destination = await Effect.runPromise(
    Effect.gen(function* () {
      const a = yield* createAgency("North", crypto.randomUUID());
      const b = yield* createAgency("South", crypto.randomUUID());
      yield* bind(north, a);
      yield* bind(south, b);
      return b;
    }).pipe(Effect.provide(base))
  );
  const [first, second] = await Promise.all([visit(north), visit(south)]);
  const markup = await first.text();
  expect(markup).toContain("Welcome to North");
  expect(await second.text()).toContain("Welcome to South");
  const link = markup.match(signInPattern)?.[1];
  expect(link).toBeTruthy();
  expect((await visit(south, link)).status).toBe(404);
  expect((await visit("unknown.studio.test")).status).toBe(404);
  await Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE brand_domain_claims SET verified_until=NULL, revoked_at=now() WHERE hostname=${north}`;
      yield* bind(north, destination);
    }).pipe(Effect.provide(pg))
  );
  expect((await visit(north, link)).status).toBe(404);
  expect(await (await visit(north)).text()).toContain("Welcome to South");
  const request = new Request("https://" + north);
  expect((await serveBrandDomain(request, {}, pg)).status).toBe(503);
  expect(
    (
      await serveBrandDomain(
        request,
        { ...env, APP_BASE_URL: "https://" + north },
        pg
      )
    ).status
  ).toBe(503);
});
