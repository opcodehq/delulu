import { generateKeyPairSync } from "node:crypto";
import { UnauthorizedError } from "@delulu/contracts";
import {
  MetaConsentApi,
  type MetaStart,
} from "@delulu/contracts/meta-advertising";
import { metaTestDatabase } from "@delulu/db/testing/meta-advertising";
import {
  ClerkTokenVerifier,
  IdentityService,
  RateLimiterService,
} from "@delulu/services";
import { installMetaRevision } from "@delulu/services/private-meta-advertising";
import { Effect, Layer, Redacted } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { SqlClient } from "effect/sql";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { makeBaseLayer } from "../src/base-layer";
import type { Env } from "../src/env";
import { MetaConsentHandlers } from "../src/meta-advertising-handlers";

const subjects = {
  owner: `meta_owner_${crypto.randomUUID()}`,
  stranger: `meta_stranger_${crypto.randomUUID()}`,
};
const clerk = Layer.succeed(
  ClerkTokenVerifier,
  ClerkTokenVerifier.of({
    verify: (token) =>
      token === "owner" || token === "stranger"
        ? Effect.succeed({ sub: subjects[token] })
        : Effect.fail(new UnauthorizedError({ message: "Invalid session" })),
  })
);
const shared = makeBaseLayer(
  {
    DATABASE_URL:
      process.env.DATABASE_URL ??
      "postgres://delulu:delulu@localhost:5432/delulu",
    ENCRYPTION_SECRET: "meta-http-test-secret",
    DELULU_DEPLOYMENT_MODE: "self_hosted",
    APP_BASE_URL: "https://app.example.com",
    AS_SIGNING_KEY: generateKeyPairSync("ec", { namedCurve: "P-256" })
      .privateKey.export({ type: "pkcs8", format: "pem" })
      .toString(),
  } as unknown as Env,
  {
    clerk,
    rateLimiter: RateLimiterService.inMemoryLayer({ sessionPerMinute: 100 }),
  }
);
const { pg, create, drop } = metaTestDatabase();
const base = Layer.merge(shared, pg);
const { handler, dispose } = HttpRouter.toWebHandler(
  HttpApiBuilder.layer(MetaConsentApi).pipe(
    Layer.provide(MetaConsentHandlers),
    Layer.provideMerge(base),
    Layer.provide(HttpServer.layerServices)
  )
);
let workspaceId: string;
beforeAll(async () => {
  workspaceId = await Effect.runPromise(
    Effect.gen(function* () {
      yield* create;
      const user = yield* (yield* IdentityService).resolve({
        sub: subjects.owner,
      });
      const id = user.personalWorkspace!.id;
      yield* installMetaRevision(id, {
        appId: "123",
        secret: Redacted.make("test-private-secret"),
        redirectUri: "https://app.example.com/ads/meta",
      });
      return id;
    }).pipe(Effect.provide(base))
  );
});
afterAll(async () => {
  await dispose();
  await Effect.runPromise(drop.pipe(Effect.provide(pg)));
});
afterEach(() => vi.restoreAllMocks());
const call = (name: string, body: unknown, token = "owner") =>
  handler(
    new Request(
      "https://api.test/v1/workspaces/" +
        workspaceId +
        "/advertising/meta/" +
        name,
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
async function start() {
  const response = await call("start", {});

  const { url, attemptId, proof } =
    (await response.json()) as typeof MetaStart.Type;
  return {
    response,
    attempt: { attemptId, proof },
    state: new URL(url).searchParams.get("state")!,
  };
}
it("requires an authenticated workspace session and rejects foreign and lost proofs before exchange", async () => {
  const send = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("unexpected provider call"));
  expect((await call("start", {}, "")).status).toBe(401);
  const { attempt, state, response } = await start();
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const other = await start();
  expect((await call("status", attempt, "stranger")).status).toBe(403);
  expect(
    (await call("status", { ...attempt, proof: other.attempt.proof })).status
  ).toBe(403);
  expect((await call("status", { attemptId: attempt.attemptId })).status).toBe(
    400
  );
  expect(
    (
      await call("callback", {
        ...attempt,
        state: other.state,
        code: "private-code",
      })
    ).status
  ).toBe(403);
  const malformed = await call("callback", {
    ...attempt,
    state,
    code: "private-code",
    manager: "act_1",
  });
  expect(malformed.status).toBe(400);
  const error = await malformed.text();
  expect(error).not.toContain("private-code");
  expect(error).not.toContain("act_1");
  expect(error).not.toContain(attempt.proof);
  expect(await (await call("cancel", attempt)).json()).toEqual({
    phase: "cancelled",
  });
  expect(
    (await call("callback", { ...attempt, state, code: "private-code" })).status
  ).toBe(409);
  expect(send).not.toHaveBeenCalled();
});
const account = {
  id: "act_42",
  account_id: "42",
  account_status: 1,
  name: "Test account",
  currency: "USD",
  timezone_name: "UTC",
};
it("resumes interrupted inspection and recovers an exact completed receipt without another exchange", async () => {
  const { attempt, state } = await start();
  const deadline = Math.floor(Date.now() / 1000) + 600;
  const inspect = () =>
    Response.json({
      data: {
        type: "USER",
        is_valid: true,
        app_id: "123",
        user_id: "7",
        scopes: ["ads_read"],
        expires_at: deadline,
        data_access_expires_at: deadline,
      },
    });
  const send = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("Unexpected provider call"))
    .mockResolvedValueOnce(Response.json({ access_token: "token-private" }))
    .mockResolvedValueOnce(new Response("token-private", { status: 503 }))
    .mockResolvedValueOnce(inspect())
    .mockResolvedValueOnce(Response.json({ data: [account] }))
    .mockResolvedValueOnce(Response.json(account))
    .mockResolvedValueOnce(inspect());
  const payload = { ...attempt, state, code: "private-code" };
  const interrupted = await call("callback", payload);
  expect(interrupted.status).toBe(503);
  expect(await interrupted.text()).not.toContain("token-private");
  expect(await (await call("status", attempt)).json()).toEqual({
    phase: "received",
  });
  expect((await call("callback", payload)).status).toBe(409);
  expect(await (await call("resume", attempt)).json()).toEqual({
    phase: "selecting",
  });
  expect(await (await call("accounts", attempt)).json()).toEqual({
    accounts: [
      {
        id: "act_42",
        name: "Test account",
        currency: "USD",
        status: 1,
        timeZone: "UTC",
      },
    ],
    nextCursor: null,
  });
  const receipt = { completionId: crypto.randomUUID(), accountIds: ["act_42"] };
  const command = { ...attempt, ...receipt };
  expect(
    (await call("complete", { ...command, manager: "act_1" })).status
  ).toBe(400);
  expect(await (await call("complete", command)).json()).toEqual(receipt);
  expect(await (await call("complete", command)).json()).toEqual(receipt);
  expect(await (await call("status", attempt)).json()).toEqual({
    phase: "completed",
    receipt,
  });
  expect((await call("cancel", attempt)).status).toBe(409);
  expect((await call("linked", {}, "stranger")).status).toBe(403);
  const linked = await call("linked", {});
  expect(linked.headers.get("cache-control")).toBe("no-store");
  const page = (await linked.json()) as { accounts: { grantId: string }[] };
  expect(page).toEqual({
    accounts: [
      {
        id: "act_42",
        name: "Test account",
        currency: "USD",
        status: 1,
        timeZone: "UTC",
        grantId: expect.any(String),
        expiresAt: expect.any(String),
        access: "connected",
      },
    ],
    nextCursor: null,
  });
  const remove = { accountId: "act_42", grantId: page.accounts[0]!.grantId };
  const query = {
    ...remove,
    level: "account",
    since: "2026-02-01",
    until: "2026-02-28",
  };
  expect((await call("report", query, "stranger")).status).toBe(403);
  for (const change of [
    { since: "2026-02-29" },
    { since: "2026-03-01" },
    { level: "invalid" },
    { accountId: "act_42/insights" },
    { access_token: "untrusted" },
  ]) {
    expect((await call("report", { ...query, ...change })).status).toBe(400);
  }
  send.mockResolvedValueOnce(Response.json(account)).mockResolvedValueOnce(
    Response.json({
      data: [
        {
          account_id: "42",
          account_currency: "USD",
          date_start: query.since,
          date_stop: query.until,
          spend: "0.00",
          clicks: "0",
          access_token: "private",
        },
      ],
    })
  );
  const report = await call("report", query);
  expect(report.headers.get("cache-control")).toBe("no-store");
  expect(await report.json()).toEqual({
    accountId: "act_42",
    level: "account",
    since: query.since,
    until: query.until,
    currency: "USD",
    timeZone: "UTC",
    fetchedAt: expect.any(String),
    rows: [
      {
        id: "act_42",
        name: "Test account",
        campaignId: null,
        adSetId: null,
        spend: "0.00",
        impressions: null,
        clicks: "0",
        attributionSetting: null,
      },
    ],
    nextCursor: null,
  });
  expect((await call("creatives", query)).status).toBe(400);
  send.mockResolvedValueOnce(Response.json(account)).mockResolvedValueOnce(
    Response.json({
      data: [
        {
          id: "33",
          account_id: "42",
          name: "Launch",
          status: "ACTIVE",
          object_type: "VIDEO",
          access_token: "private",
        },
      ],
    })
  );
  const creatives = await call("creatives", remove);
  expect(creatives.headers.get("cache-control")).toBe("no-store");
  expect(await creatives.json()).toEqual({
    accountId: "act_42",
    creatives: [
      { id: "33", name: "Launch", status: "ACTIVE", objectType: "VIDEO" },
    ],
    nextCursor: null,
    fetchedAt: expect.any(String),
  });
  expect((await call("disconnect", remove, "stranger")).status).toBe(403);
  expect(
    (await call("disconnect", { accountId: remove.accountId })).status
  ).toBe(400);
  expect(await (await call("disconnect", remove)).json()).toEqual({
    disconnected: true,
  });
  expect(await (await call("disconnect", remove)).json()).toEqual({
    disconnected: false,
  });
  expect(await (await call("complete", command)).json()).toEqual(receipt);
  expect(await (await call("linked", {})).json()).toEqual({
    accounts: [],
    nextCursor: null,
  });
  expect((await call("report", query)).status).toBe(403);
  expect(send).toHaveBeenCalledTimes(10);
});
it("keeps uncertain issuance terminal after the claim window closes", async () => {
  const { attempt, state } = await start();
  const send = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("unknown"));
  const payload = { ...attempt, state, code: "code" };
  expect((await call("callback", payload)).status).toBe(409);
  await Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE meta_ad_attempts SET claimed_at=clock_timestamp()-interval '61 seconds' WHERE id=${attempt.attemptId}`;
    }).pipe(Effect.provide(pg))
  );
  expect(await (await call("resume", attempt)).json()).toEqual({
    phase: "uncertain",
  });
  expect((await call("callback", payload)).status).toBe(409);
  expect(send).toHaveBeenCalledTimes(1);
});
