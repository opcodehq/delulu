import { MetaConsentApi } from "@delulu/contracts/meta-advertising";
import { metaTestDatabase } from "@delulu/db/testing/meta-advertising";
import { IdentityService } from "@delulu/services";
import { installMetaRevision } from "@delulu/services/private-meta-advertising";
import { Effect, Layer, Redacted } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { SqlClient } from "effect/sql";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";

import { MetaConsentHandlers } from "../src/meta-advertising-handlers";
import {
  advertisingBase,
  advertisingCalls,
  cleanupEvidence,
  subjects,
} from "./advertising-fixture";

const { pg, create, drop } = metaTestDatabase();
const base = advertisingBase(pg);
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
const { call, start } = advertisingCalls(handler, "meta", () => workspaceId);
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
        mode: "report",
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

it("retires abandoned Meta credentials only on enabled and due maintenance runs", async () => {
  const { attempt } = await start();
  const check = await Effect.runPromise(
    cleanupEvidence("meta", attempt.attemptId).pipe(Effect.provide(base))
  );
  expect(check.disabled).toEqual([{ phase: "pending" }]);
  expect(check.first).toEqual([{ phase: "expired" }]);
  expect(check.lease?.lastCompletedAt).toBeInstanceOf(Date);
  expect(check.again).toEqual(check.lease);
});

it("requires explicit management consent and rechecks account tasks and scope at completion", async () => {
  const send = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("Unexpected Meta call"));
  const queue = (...items: unknown[]) => {
    for (const item of items) {
      send.mockResolvedValueOnce(Response.json(item));
    }
  };
  const deadline = Math.floor(Date.now() / 1000) + 600;
  const inspect = (scopes: string[]) => ({
    data: {
      app_id: "123",
      user_id: "7",
      is_valid: true,
      type: "USER",
      scopes,
      expires_at: deadline,
      data_access_expires_at: deadline,
    },
  });
  const report = inspect(["ads_read"]);
  const both = inspect(["ads_read", "ads_management"]);
  const writable = { ...account, user_tasks: ["ADVERTISE", "ANALYZE"] };
  const viewer = { ...account, user_tasks: ["ANALYZE"] };
  const issued = { access_token: "private-token" };
  expect((await call("start", { mode: "admin" })).status).toBe(400);
  expect((await call("start", { mode: "manage" }, "stranger")).status).toBe(
    403
  );
  const response = await call("start", { mode: "manage" });
  expect(response.status).toBe(200);
  const { url, attemptId, proof } = (await response.json()) as {
    url: string;
    attemptId: string;
    proof: string;
  };
  const target = new URL(url);
  expect(target.searchParams.get("scope")).toBe("ads_read,ads_management");
  const attempt = { attemptId, proof };
  queue(issued, report);
  expect(
    (
      await call("callback", {
        ...attempt,
        state: target.searchParams.get("state"),
        code: "private",
      })
    ).status
  ).toBe(403);
  queue(both, {
    data: [
      writable,
      { ...viewer, id: "act_55", account_id: "55" },
      { ...writable, id: "act_56", account_id: "56", account_status: 2 },
    ],
  });
  const selecting = { phase: "selecting", management: true };
  expect(await (await call("resume", attempt)).json()).toEqual(selecting);
  expect(await (await call("status", attempt)).json()).toEqual(selecting);
  expect(await (await call("accounts", attempt)).json()).toMatchObject({
    accounts: [{ id: account.id }],
  });
  expect(
    new URL(String(send.mock.calls.at(-1)?.[0])).searchParams.get("fields")
  ).toContain("user_tasks");
  const command = {
    ...attempt,
    accountIds: [account.id],
    completionId: crypto.randomUUID(),
  };
  for (const invalid of [viewer, account, { ...writable, account_status: 2 }]) {
    queue(invalid);
    expect((await call("complete", command)).status).toBe(403);
  }
  queue(writable, report);
  expect((await call("complete", command)).status).toBe(403);
  expect(await (await call("linked", {})).json()).toEqual({
    accounts: [],
    nextCursor: null,
  });
  queue(writable, both);
  expect((await call("complete", command)).status).toBe(200);
  const linked = (await (await call("linked", {})).json()) as {
    accounts: { id: string; mode: string; grantId: string }[];
  };
  expect(linked.accounts).toMatchObject([{ id: account.id, mode: "manage" }]);
  const previous = linked.accounts[0]!.grantId;
  const preview = "campaigns/preview";
  const draft = {
    accountId: account.id,
    grantId: previous,
    name: "Summer hiring",
    currency: "USD",
    lifetimeBudgetMinor: "9007199254740993",
    objective: "OUTCOME_TRAFFIC",
    categories: ["EMPLOYMENT"],
    categoryCountries: ["US", "CA"],
  };
  const before = send.mock.calls.length;
  for (const patch of [
    { execution_options: [] },
    { status: "ACTIVE" },
    { categories: [] },
    { categories: ["EMPLOYMENT", "NONE"] },
    { categoryCountries: [] },
    { lifetimeBudgetMinor: "1.5" },
    { lifetimeBudgetMinor: "9223372036854775808" },
    { categories: ["NONE"] },
    { categoryCountries: ["US", "US"] },
  ]) {
    expect((await call(preview, { ...draft, ...patch })).status).toBe(400);
  }
  expect((await call(preview, draft, "stranger")).status).toBe(403);
  expect((await call(preview, { ...draft, currency: "EUR" })).status).toBe(422);
  expect(send).toHaveBeenCalledTimes(before);
  queue(report);
  expect((await call(preview, draft)).status).toBe(403);
  queue(both, viewer);
  expect((await call(preview, draft)).status).toBe(403);
  queue(both, writable, { success: true, id: "unexpected-write" });
  expect((await call(preview, draft)).status).toBe(422);
  queue(both, writable, { success: true });
  const validated = await call(preview, draft);
  expect(validated.status).toBe(200);
  expect(validated.headers.get("cache-control")).toBe("no-store");
  const result = (await validated.json()) as { revision: string };
  expect(result).toMatchObject({
    draft: { ...draft, categoryCountries: ["CA", "US"] },
    validationOnly: true,
    status: "PAUSED",
    buyingType: "AUCTION",
    bidStrategy: "LOWEST_COST_WITHOUT_CAP",
    timeZone: "UTC",
  });
  expect(result.revision).toHaveLength(64);
  const [endpoint, init] = send.mock.calls.at(-1)!;
  expect(String(endpoint)).toBe(
    "https://graph.facebook.com/v25.0/act_42/campaigns"
  );
  expect(init).toMatchObject({
    method: "POST",
    redirect: "error",
    headers: { authorization: "Bearer private-token" },
  });
  expect(Object.fromEntries(new URLSearchParams(String(init?.body)))).toEqual({
    name: draft.name,
    objective: draft.objective,
    lifetime_budget: draft.lifetimeBudgetMinor,
    buying_type: "AUCTION",
    bid_strategy: "LOWEST_COST_WITHOUT_CAP",
    status: "PAUSED",
    special_ad_categories: '["EMPLOYMENT"]',
    special_ad_category_country: '["CA","US"]',
    appsecret_proof: expect.any(String),
    execution_options: '["validate_only"]',
  });
  queue(both, writable, { success: true }, both, writable, { success: true });
  expect(
    await (
      await call(preview, { ...draft, categoryCountries: ["CA", "US"] })
    ).json()
  ).toEqual(result);
  expect(
    await (
      await call(preview, { ...draft, lifetimeBudgetMinor: "9007199254740992" })
    ).json()
  ).not.toEqual(result);
  const reconnect = await start();
  queue(issued, both, account, both);
  expect(
    (
      await call("callback", {
        ...reconnect.attempt,
        state: reconnect.state,
        code: "second",
      })
    ).status
  ).toBe(200);
  expect(
    (
      await call("complete", {
        ...reconnect.attempt,
        accountIds: [account.id],
        completionId: crypto.randomUUID(),
      })
    ).status
  ).toBe(200);
  const fresh = (await (await call("linked", {})).json()) as typeof linked;
  expect(fresh.accounts).toMatchObject([{ mode: "report", id: account.id }]);
  expect(fresh.accounts[0]?.grantId).not.toBe(previous);
  const count = send.mock.calls.length;
  expect((await call(preview, draft)).status).toBe(403);
  expect(
    (await call(preview, { ...draft, grantId: fresh.accounts[0]!.grantId }))
      .status
  ).toBe(403);
  expect(send).toHaveBeenCalledTimes(count);
  await Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE meta_ad_grants SET mode='manage' WHERE workspace_id=${workspaceId} AND id=${fresh.accounts[0]!.grantId}`;
    }).pipe(Effect.provide(pg))
  );
  const selection = {
    accountId: account.id,
    grantId: fresh.accounts[0]!.grantId,
  };
  expect((await call("creatives", selection)).status).toBe(403);
  expect(send).toHaveBeenCalledTimes(count);
  expect((await call("disconnect", selection)).status).toBe(200);
});
