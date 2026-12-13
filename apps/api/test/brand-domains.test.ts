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
import { integrationMaintenance } from "../src/maintenance";
import { advertisingBase, subjects } from "./advertising-fixture";

const { pg, create, drop } = proposalDatabase("brand-domains");
const base = advertisingBase(pg);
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
let agencyId: string;
beforeAll(async () => {
  agencyId = await Effect.runPromise(
    Effect.gen(function* () {
      yield* create;
      const user = yield* (yield* IdentityService).resolve({
        sub: subjects.owner,
      });
      const agency = yield* AgencyService;
      const owner = {
        userId: user.user.id,
        credential: "session",
        scopes: "full",
      } as const;
      const created = yield* agency.create(owner, { name: "Studio" });
      yield* agency.patchBrand(owner, created.id, {
        displayName: "Studio",
        accentColor: "#123456",
        expectedRevision: 1,
        published: true,
      });
      return created.id;
    }).pipe(Effect.provide(base))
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
  expect((await call("revoke", id)).status).toBe(400);
  expect(
    (await call("revoke", { ...id, action: "REVOKE_DOMAIN" }, "stranger"))
      .status
  ).toBe(403);
  expect(await resolve()).toMatchObject({ claimId: id.id });
  const revoke = () => call("revoke", { ...id, action: "REVOKE_DOMAIN" });
  expect(await (await revoke()).json()).toEqual(await (await revoke()).json());
  expect(await resolve()).toBeNull();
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
