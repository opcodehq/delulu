import { BrandDomainApi } from "@delulu/contracts/brand-domains";
import { MemberId, makeId, PostId, WorkspaceId } from "@delulu/core";
import { proposalDatabase } from "@delulu/db/testing/proposal";
import {
  AgencyService,
  ConnectionsService,
  IdentityService,
  ShareLinkService,
} from "@delulu/services";
import { resolveDomain } from "@delulu/services/private-brand-domains";
import { Effect, Layer, Redacted } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { SqlClient } from "effect/sql";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { buildWebHandler } from "../src/app";
import { brandDomainHandlers } from "../src/brand-domain-handlers";
import { serveBrandDomain } from "../src/brand-ingress";
import { integrationMaintenance } from "../src/maintenance";
import { advertisingBase, subjects } from "./advertising-fixture";

const { pg, create, drop } = proposalDatabase("brand-domains");
const base = advertisingBase(pg);
const brandedLocation =
  /^https:\/\/login\.agency\.test\/connection\/[a-f0-9]{64}$/;
const helpLocation =
  /^https:\/\/help\.agency\.test\/connection-help\/[a-f0-9]{64}$/;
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
const bind = (host: string, agency: string, providerId: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO brand_domain_claims(id,brand_id,hostname,proof,routing_target,zone_id,provider_id,
      ownership,routing,hostname_active,certificate_active,checked_at,verified_until)
      SELECT ${crypto.randomUUID()},id,${host},${crypto.randomUUID()},${operator.target},${operator.zoneId},${providerId},
      true,true,true,true,now(),now()+interval '5 minutes' FROM brands WHERE agency_id=${agency}`;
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
    agencyId,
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
    agencyId,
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
  const revoked = await (await revoke()).json();
  expect(revoked).toMatchObject({ agencyId, ...id });
  expect(revoked).toEqual(await (await revoke()).json());
  expect(await resolve()).toBeNull();
  expect((await visit("/")).status).toBe(404);
  expect((await visit(current!)).status).toBe(404);
  expect((await call("refresh", id)).status).toBe(404);
  expect(await (await call("status", id)).json()).toMatchObject({
    agencyId,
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
  const destination = await Effect.runPromise(
    Effect.gen(function* () {
      const a = yield* createAgency("North", crypto.randomUUID());
      const b = yield* createAgency("South", crypto.randomUUID());
      yield* bind(north, a, hostnameIds[north]);
      yield* bind(south, b, hostnameIds[south]);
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
      yield* bind(north, destination, hostnameIds[north]);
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

const browserSetup = (host: string) => {
  const workspace = makeId(WorkspaceId);
  const record = crypto.randomUUID();
  const settings = {
    JOBS: {
      idFromName: (key: string) => key,
      get: () => ({
        fetch: async (request: Request) => {
          if (
            request.url !== "https://jobs/prepare" ||
            request.method !== "POST"
          ) {
            throw new Error("Unexpected job request");
          }
          return new Response(null, { status: 204 });
        },
      }),
    },
    BRAND_DOMAIN_RECHECKS: JSON.stringify({
      hostnameIds: { [host]: record },
      reservedRoots: operator.reservedRoots,
      zoneId: operator.zoneId,
      target: operator.target,
    }),
    BRAND_CONNECTION_RETURNS: JSON.stringify({ [workspace]: host }),
    CONNECTION_STATE_SECRET: "fixture-state-secret",
  };
  const sub = crypto.randomUUID();
  const setup = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const agency = yield* createAgency("Return Studio", sub);
    const { user } = yield* (yield* IdentityService).resolve({ sub });
    yield* sql`INSERT INTO workspaces (id,name,is_personal,billing_owner_user_id,billing_account_id,agency_id)
      SELECT ${workspace},'Customer',false,NULL,id,${agency} FROM billing_accounts WHERE agency_id=${agency}`;
    yield* sql`INSERT INTO workspace_members (id,workspace_id,user_id,role) VALUES (${makeId(MemberId)},${workspace},${user.id},'editor')`;
    yield* bind(host, agency, record);
    const connections = yield* ConnectionsService;
    return { connections, sql, user };
  });
  return { workspace, settings, setup };
};

it("binds one browser OAuth attempt to the workspace and fresh domain without disclosing the account", async () => {
  const host = "login.agency.test";
  const { workspace, settings, setup } = browserSetup(host);
  const profile = String(Date.now());
  const send = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (input) => {
      const url = new URL(String(input));
      if (url.origin !== "https://graph.threads.net") {
        throw new Error("unexpected provider");
      }
      return url.pathname.endsWith("/me")
        ? Response.json({ id: profile, username: "private-user" })
        : Response.json({ access_token: "private-token", expires_in: 3600 });
    });
  await Effect.runPromise(
    Effect.gen(function* () {
      const { connections, sql, user } = yield* setup;
      const mint = Effect.fnUntraced(function* (
        client?: "cli" | "mcp",
        target?: "onboarding-connect"
      ) {
        const grant = yield* connections.mint(
          workspace,
          "THREADS",
          { userId: user.id, credential: "session", scopes: "full" },
          false,
          client,
          target
        );
        return new URL(grant.url).searchParams.get("state")!;
      });
      const complete = (state: string) =>
        connections.handleCallback({
          platform: "threads",
          state,
          code: "private-code",
          error: null,
          errorReason: null,
        });
      for (const state of [
        yield* mint("cli"),
        yield* mint("mcp"),
        yield* mint(undefined, "onboarding-connect"),
      ]) {
        expect(state.startsWith("v2.")).toBe(true);
      }
      const state = yield* mint();
      expect(state.startsWith("v3.")).toBe(true);
      const attempts = yield* Effect.all(
        [Effect.result(complete(state)), Effect.result(complete(state))],
        { concurrency: 2 }
      );
      expect(attempts.map((a) => a._tag).sort()).toEqual([
        "Failure",
        "Success",
      ]);
      const completed = attempts.find((a) => a._tag === "Success")!.success;
      const location = completed.response.headers.get("location")!;
      expect(location).toMatch(brandedLocation);
      expect(completed.response.headers.get("referrer-policy")).toBe(
        "no-referrer"
      );
      const page = yield* Effect.promise(() =>
        serveBrandDomain(
          new Request(location),
          { ...settings, APP_BASE_URL: "https://app.platform.test" },
          pg
        )
      );
      expect(page.status).toBe(200);
      const body = yield* Effect.promise(() => page.text());
      expect(body).toContain("Return Studio");
      expect(body).toContain("Open workspace");
      expect(body).not.toContain("private-user");
      expect(send).toHaveBeenCalledTimes(3);
      expect((yield* Effect.result(complete(state)))._tag).toBe("Failure");
      const downgraded = yield* mint();
      yield* sql`UPDATE workspace_members SET role='viewer' WHERE workspace_id=${workspace}`;
      expect((yield* Effect.result(complete(downgraded)))._tag).toBe("Failure");
      yield* sql`UPDATE workspace_members SET role='editor' WHERE workspace_id=${workspace}`;
      const revoked = yield* mint();
      const racing = yield* mint();
      const revoke = sql`UPDATE brand_domain_claims SET revoked_at=now(),verified_until=NULL WHERE hostname=${host}`;
      send.mockImplementationOnce(async () => {
        await Effect.runPromise(revoke);
        return Response.json({
          access_token: "private-token",
          expires_in: 3600,
        });
      });
      const before =
        yield* sql`SELECT xmin::text AS revision FROM connections WHERE workspace_id=${workspace}`;
      expect(before).toHaveLength(1);
      const cancelled = yield* complete(racing);
      expect(cancelled.response.headers.get("location")).not.toContain(host);
      expect(
        yield* sql`SELECT xmin::text AS revision FROM connections WHERE workspace_id=${workspace}`
      ).toEqual(before);
      expect(send).toHaveBeenCalledTimes(6);
      expect((yield* Effect.result(complete(revoked)))._tag).toBe("Failure");
      expect(send).toHaveBeenCalledTimes(6);
    }).pipe(Effect.provide(advertisingBase(pg, subjects, settings)))
  );
});

it("returns denied browser connections to verified help without forwarding provider details", async () => {
  const host = "help.agency.test";
  const { workspace, settings, setup } = browserSetup(host);
  const config = { ...settings, APP_BASE_URL: "https://app.platform.test" };
  const send = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("unexpected request"));
  await Effect.runPromise(
    Effect.gen(function* () {
      const { connections, sql, user } = yield* setup;
      const web = buildWebHandler(advertisingBase(pg, subjects, settings));
      yield* Effect.addFinalizer(() => Effect.promise(() => web.dispose()));
      const mint = Effect.fnUntraced(function* () {
        const grant = yield* connections.mint(workspace, "THREADS", {
          userId: user.id,
          credential: "session",
          scopes: "full",
        });
        return new URL(grant.url).searchParams.get("state")!;
      });
      const callback = (state: string, query: string, platform = "threads") =>
        Effect.promise(() =>
          (web.handler as (request: Request) => Promise<Response>)(
            new Request(
              "https://api.test/v1/connections/callback/" +
                platform +
                "?state=" +
                encodeURIComponent(state) +
                "&" +
                query
            )
          )
        );
      const visit = (url: string) =>
        Effect.promise(() => serveBrandDomain(new Request(url), config, pg));
      const state = yield* mint();
      const denied =
        "error=access_denied&error_reason=user_denied&error_description=private-user";
      expect(
        (yield* callback(state, denied, "facebook")).headers.get("location")
      ).not.toContain(host);
      const response = yield* callback(state, denied);
      expect(response.status).toBe(303);
      expect(response.headers.get("referrer-policy")).toBe("no-referrer");
      expect(response.headers.get("cache-control")).toBe("no-store");
      const location = response.headers.get("location")!;
      expect(location).toMatch(helpLocation);
      const page = yield* visit(location);
      expect(page.status).toBe(200);
      expect(page.headers.has("set-cookie")).toBe(false);
      const body = yield* Effect.promise(() => page.text());
      expect(body).toContain("Return Studio");
      expect(body).toContain("Connected Accounts");
      expect(body).toMatch(signInPattern);
      for (const value of [
        state,
        workspace,
        "private-user",
        "access_denied",
        "user_denied",
      ]) {
        expect(body).not.toContain(value);
      }
      expect(
        (yield* visit(location + "?returnTo=https://other.test")).status
      ).toBe(404);
      expect(
        (yield* callback(state, "code=private")).headers.get("location")
      ).not.toContain(host);
      const mixed = yield* callback(
        yield* mint(),
        "code=private&error=server_error"
      );
      expect(mixed.headers.get("location")).toBe(location);
      const pending = yield* mint();
      yield* sql`UPDATE brand_domain_claims SET revoked_at=now(),verified_until=NULL WHERE hostname=${host}`;
      expect((yield* visit(location)).status).toBe(404);
      expect(
        (yield* callback(pending, denied)).headers.get("location")
      ).not.toContain(host);
      expect(send).not.toHaveBeenCalled();
      expect(
        yield* sql`SELECT id FROM connections WHERE workspace_id=${workspace}`
      ).toHaveLength(0);
    }).pipe(
      Effect.scoped,
      Effect.provide(advertisingBase(pg, subjects, settings))
    )
  );
});

it("brands destination choices, permits one valid save and rejects revoked selections", async () => {
  const host = "pick.agency.test";
  const { workspace, settings, setup } = browserSetup(host);
  const send = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("unexpected request"));
  await Effect.runPromise(
    Effect.gen(function* () {
      const { connections, sql, user } = yield* setup;
      const start = Effect.fnUntraced(function* () {
        send
          .mockResolvedValueOnce(Response.json({ access_token: "short" }))
          .mockResolvedValueOnce(Response.json({ access_token: "long" }))
          .mockResolvedValueOnce(
            Response.json({
              data: [
                {
                  id: "101",
                  name: "Bakery",
                  tasks: ["CREATE_CONTENT"],
                  access_token: "secret-token",
                },
                {
                  id: "102",
                  name: "Cafe",
                  tasks: ["CREATE_CONTENT"],
                  access_token: "another-token",
                },
              ],
            })
          );
        const grant = yield* connections.mint(workspace, "FACEBOOK", {
          userId: user.id,
          credential: "session",
          scopes: "full",
        });
        const state = new URL(grant.url).searchParams.get("state")!;
        expect(state.startsWith("v3.")).toBe(true);
        const { response } = yield* connections.handleCallback({
          state,
          platform: "facebook",
          code: "fixture",
          error: null,
          errorReason: null,
        });
        const picker = new URL(response.headers.get("location")!);
        expect(picker.pathname).toBe("/facebook-page-select");
        return { state, selectionId: picker.searchParams.get("selection")! };
      });
      const first = yield* start();
      const second = yield* start();
      const choices = yield* connections.listFacebookPages(first);
      expect(choices.brand?.displayName).toBe("Return Studio");
      expect(choices.targets).toHaveLength(2);
      expect(JSON.stringify(choices)).not.toContain("secret-token");
      expect(
        (yield* Effect.result(
          connections.listFacebookPages({ ...first, state: second.state })
        ))._tag
      ).toBe("Failure");
      const save = (targetId: string) =>
        connections
          .completeFacebookPage({ ...first, targetId })
          .pipe(Effect.result);
      expect((yield* save("unknown"))._tag).toBe("Failure");
      const saved = yield* Effect.all([save("101"), save("102")], {
        concurrency: 2,
      });
      expect(saved.map((item) => item._tag).sort()).toEqual([
        "Failure",
        "Success",
      ]);
      const result = saved.find((item) => item._tag === "Success")!.success;
      expect(result.brandReturn).toBe(choices.brandReturn);
      expect(result.brandReturn).toBeDefined();
      expect(new URL(result.brandReturn!).hostname).toBe(host);
      yield* sql`UPDATE brand_domain_claims SET revoked_at=now(),verified_until=NULL WHERE hostname=${host}`;
      expect(
        (yield* Effect.result(connections.listFacebookPages(second)))._tag
      ).toBe("Failure");
      expect(
        (yield* Effect.result(
          connections.completeFacebookPage({ ...second, targetId: "102" })
        ))._tag
      ).toBe("Failure");
      expect(
        yield* sql`SELECT id FROM connections WHERE workspace_id=${workspace}`
      ).toHaveLength(1);
    }).pipe(Effect.provide(advertisingBase(pg, subjects, settings)))
  );
});

it("pins review URLs to a verified domain while enforcing live share access", async () => {
  const host = "review.agency.test";
  const { workspace, settings, setup } = browserSetup(host);
  const otherHost = "other.review.test";
  const other = browserSetup(otherHost);
  const registry = JSON.parse(settings.BRAND_DOMAIN_RECHECKS);
  const config = {
    ...settings,
    BRAND_DOMAIN_RECHECKS: JSON.stringify({
      ...registry,
      hostnameIds: {
        ...registry.hostnameIds,
        ...JSON.parse(other.settings.BRAND_DOMAIN_RECHECKS).hostnameIds,
      },
    }),
    BRAND_REVIEW_HOSTS: JSON.stringify({
      [workspace]: host,
      [other.workspace]: host,
    }),
    APP_BASE_URL: "https://app.platform.test",
  };
  await Effect.runPromise(
    Effect.gen(function* () {
      const { sql } = yield* setup;
      const shares = yield* ShareLinkService;
      yield* other.setup;
      const draft = Effect.fnUntraced(function* (workspace: WorkspaceId) {
        const [member] = yield* sql<{
          id: string;
        }>`SELECT id FROM workspace_members WHERE workspace_id=${workspace}`;
        const postId = makeId(PostId);
        yield* sql`INSERT INTO posts (id,workspace_id,status,content,created_by_member_id,source)
 VALUES (${postId},${workspace},'draft','{"groups":[{"id":"group","isDefault":true,"segments":[{"text":"Preview","media":[]}]}]}'::jsonb,${member!.id},'app')`;
        return { workspaceId: workspace, postId, memberId: member!.id };
      });
      const foreign = yield* shares.create({
        ...(yield* draft(other.workspace)),
        access: "anyone",
      });
      expect(foreign.reviewUrl).toBeUndefined();
      const request = yield* draft(workspace);
      const { postId } = request;
      const link = yield* shares.create({ ...request, access: "anyone" });
      expect(link.reviewUrl).toBeDefined();
      const url = new URL(link.reviewUrl!);
      expect(url.origin).toBe("https://" + host);
      expect(url.pathname.startsWith("/review/")).toBe(true);
      expect(url.href).not.toContain(link.token);

      const visit = (href: string) =>
        Effect.promise(() => serveBrandDomain(new Request(href), config, pg));
      expect((yield* visit(url.href.replace(host, otherHost))).status).toBe(
        404
      );
      const response = yield* visit(url.href);
      expect(response.status).toBe(303);
      const aliasFrom = (result: Response) =>
        new URL(result.headers.get("location")!).pathname.slice(
          "/share/".length
        );
      const alias = aliasFrom(response);
      expect(alias.length).toBeLessThanOrEqual(100);
      const web = buildWebHandler(advertisingBase(pg, subjects, config));
      yield* Effect.addFinalizer(() => Effect.promise(() => web.dispose()));
      const publicCall = (value: string, suffix = "", init?: RequestInit) =>
        Effect.promise(async () => {
          const req = new Request(
            "https://api.test/v1/public/shares/" + value + suffix,
            init
          );
          return await (web.handler as (request: Request) => Promise<Response>)(
            req
          );
        });
      const appearance = (value: string) => publicCall(value, "/brand");
      const preview = yield* publicCall(alias);
      expect(preview.status).toBe(200);
      expect(yield* Effect.promise(() => preview.json())).toMatchObject({
        postId,
      });

      expect(response.headers.get("location")).toBe(
        config.APP_BASE_URL + "/share/" + alias
      );
      expect(response.headers.get("referrer-policy")).toBe("no-referrer");
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect((yield* visit(url.href + "?redirect=evil")).status).toBe(404);
      expect((yield* shares.view(alias, null)).brand?.displayName).toBe(
        "Return Studio"
      );
      const changed = alias.slice(0, -1) + (alias.endsWith("a") ? "b" : "a");
      expect((yield* Effect.flip(shares.view(changed, null)))._tag).toBe(
        "NotFoundError"
      );
      const feedback = yield* publicCall(alias, "/comments", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ authorName: "Reviewer", body: "Ready" }),
      });
      expect(feedback.status).toBe(200);
      expect((yield* shares.view(link.token, null)).comments[0]?.body).toBe(
        "Ready"
      );
      yield* sql`UPDATE post_share_links SET expires_at=now()-interval '1 second' WHERE id=${link.id}`;
      expect((yield* Effect.flip(shares.view(alias, null)))._tag).toBe(
        "ShareLinkExpiredError"
      );
      expect((yield* appearance(alias)).status).toBe(404);
      yield* shares.update({ ...request, renew: true });
      yield* sql`UPDATE workspaces SET public_share_links=false WHERE id=${workspace}`;
      expect((yield* Effect.flip(shares.view(alias, null)))._tag).toBe(
        "UnauthorizedError"
      );
      yield* sql`UPDATE workspaces SET public_share_links=true WHERE id=${workspace}`;
      const restricted = yield* shares.update({
        ...request,
        access: "workspace",
      });
      expect(restricted.reviewUrl).toBe(url.href);
      expect((yield* publicCall(alias)).status).toBe(401);
      const info = yield* appearance(alias);
      expect(info.status).toBe(200);
      expect(info.headers.get("cache-control")).toBe("no-store");
      const presentation = yield* Effect.promise(() => info.json());
      expect(presentation).toMatchObject({ displayName: "Return Studio" });
      expect(JSON.stringify(presentation)).not.toContain(workspace);
      expect(JSON.stringify(presentation)).not.toContain(postId);
      expect(JSON.stringify(presentation)).not.toContain("Reviewer");
      for (const invalid of [changed, link.token]) {
        const denied = yield* appearance(invalid);
        expect(denied.status).toBe(404);
        expect(denied.headers.get("cache-control")).toBe("no-store");
      }
      expect((yield* Effect.flip(shares.view(alias, null)))._tag).toBe(
        "UnauthorizedError"
      );
      expect(
        (yield* shares.view(alias, {
          userId: "member",
          authorize: (id) =>
            id === workspace ? Effect.void : Effect.fail("foreign"),
        })).postId
      ).toBe(postId);
      yield* shares.update({ ...request, access: "anyone" });
      yield* sql`UPDATE brands SET revision=revision+1 WHERE id=(SELECT brand_id FROM brand_domain_claims WHERE hostname=${host})`;
      expect((yield* visit(url.href)).status).toBe(404);
      expect((yield* Effect.flip(shares.view(alias, null)))._tag).toBe(
        "NotFoundError"
      );
      expect((yield* appearance(alias)).status).toBe(404);

      const fresh = (yield* shares.get(workspace, postId))!;
      expect(fresh.reviewUrl).not.toBe(url.href);
      const previous = aliasFrom(yield* visit(fresh.reviewUrl!));
      yield* shares.revoke(workspace, postId);
      const replacement = yield* shares.create({
        ...request,
        access: "anyone",
      });
      expect((yield* Effect.flip(shares.view(previous, null)))._tag).toBe(
        "NotFoundError"
      );
      const second = aliasFrom(yield* visit(replacement.reviewUrl!));
      expect((yield* shares.view(second, null)).postId).toBe(postId);
      yield* sql`UPDATE brand_domain_claims SET verified_until=NULL,revoked_at=now() WHERE hostname=${host}`;
      expect((yield* visit(fresh.reviewUrl!)).status).toBe(404);
      expect((yield* Effect.flip(shares.view(second, null)))._tag).toBe(
        "NotFoundError"
      );
      expect((yield* shares.get(workspace, postId))?.reviewUrl).toBeUndefined();
      expect((yield* shares.view(replacement.token, null)).postId).toBe(postId);
    }).pipe(
      Effect.scoped,
      Effect.provide(advertisingBase(pg, subjects, config))
    )
  );
});
