import { MetaConsentApi } from "@delulu/contracts/meta-advertising";
import { metaTestDatabase } from "@delulu/db/testing/meta-advertising";
import { IdentityService } from "@delulu/services";
import {
  installMetaRevision,
  retireMetaCredentials,
} from "@delulu/services/private-meta-advertising";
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
  signal,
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
    { breakdown: "hour" },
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
          actions: [
            { action_type: "purchase", value: "0", access_token: "private" },
          ],
          action_values: [{ action_type: "purchase", value: "0.00" }],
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
        actions: [{ type: "purchase", count: "0", value: "0.00" }],
      },
    ],
    nextCursor: null,
  });
  send.mockResolvedValueOnce(Response.json(account)).mockResolvedValueOnce(
    Response.json({
      data: [
        {
          account_id: "42",
          account_currency: "USD",
          date_start: query.until,
          date_stop: query.until,
          spend: "0.00",
        },
      ],
      paging: { next: "https://example.org", cursors: { after: "private" } },
    })
  );
  const daily = await call("report", { ...query, breakdown: "day" });
  expect(await daily.json()).toMatchObject({
    breakdown: "day",
    rows: [{ id: "act_42", date: query.until, spend: "0.00" }],
    nextCursor: expect.any(String),
  });
  expect((await call("ads", remove, "stranger")).status).toBe(403);
  expect((await call("ads", query)).status).toBe(400);
  send.mockResolvedValueOnce(Response.json(account)).mockResolvedValueOnce(
    Response.json({
      data: [
        {
          id: "88",
          account_id: "42",
          campaign_id: "22",
          adset_id: "44",
          name: "Opening day",
          status: "ACTIVE",
          effective_status: "ADSET_PAUSED",
          creative: {
            id: "33",
            account_id: "42",
            name: "Launch",
            status: "ACTIVE",
            object_type: "VIDEO",
            body: "private",
          },
          access_token: "secret",
        },
      ],
    })
  );
  const ads = await call("ads", remove);
  expect(ads.headers.get("cache-control")).toBe("no-store");
  expect(await ads.json()).toEqual({
    accountId: "act_42",
    fetchedAt: expect.any(String),
    nextCursor: null,
    ads: [
      {
        id: "88",
        name: "Opening day",
        campaignId: "22",
        adSetId: "44",
        status: "ACTIVE",
        effectiveStatus: "ADSET_PAUSED",
        creative: {
          id: "33",
          name: "Launch",
          status: "ACTIVE",
          objectType: "VIDEO",
        },
      },
    ],
  });
  expect((await call("campaigns", remove, "stranger")).status).toBe(403);
  expect((await call("campaigns", query)).status).toBe(400);
  send.mockResolvedValueOnce(Response.json(account)).mockResolvedValueOnce(
    Response.json({
      data: [
        {
          id: "22",
          account_id: "42",
          name: "Launch",
          status: "ACTIVE",
          effective_status: "WITH_ISSUES",
          objective: "OUTCOME_SALES",
          daily_budget: "0",
          lifetime_budget: "12345678901234567890",
          buying_type: "AUCTION",
          access_token: "secret",
        },
      ],
    })
  );
  const campaigns = await call("campaigns", remove);
  expect(campaigns.headers.get("cache-control")).toBe("no-store");
  expect(await campaigns.json()).toEqual({
    accountId: "act_42",
    currency: "USD",
    fetchedAt: expect.any(String),
    nextCursor: null,
    campaigns: [
      {
        id: "22",
        name: "Launch",
        status: "ACTIVE",
        effectiveStatus: "WITH_ISSUES",
        objective: "OUTCOME_SALES",
        dailyBudgetMinor: "0",
        lifetimeBudgetMinor: "12345678901234567890",
        buyingType: "AUCTION",
        bidStrategy: null,
      },
    ],
  });
  expect((await call("ad-sets", remove, "stranger")).status).toBe(403);
  expect((await call("ad-sets", query)).status).toBe(400);
  send.mockResolvedValueOnce(Response.json(account)).mockResolvedValueOnce(
    Response.json({
      data: [
        {
          id: "44",
          campaign_id: "22",
          account_id: "42",
          name: "Launch",
          status: "ACTIVE",
          effective_status: "CAMPAIGN_PAUSED",
          daily_budget: "0",
          lifetime_budget: "12345678901234567890",
          billing_event: "IMPRESSIONS",
          optimization_goal: "REACH",
          targeting: {
            geo_locations: { countries: ["US"] },
            publisher_platforms: ["instagram"],
            custom_audiences: [{ id: "sensitive" }],
          },
        },
      ],
    })
  );
  const sets = await call("ad-sets", remove);
  expect(sets.headers.get("cache-control")).toBe("no-store");
  expect(await sets.json()).toEqual({
    accountId: "act_42",
    currency: "USD",
    fetchedAt: expect.any(String),
    nextCursor: null,
    adSets: [
      {
        id: "44",
        campaignId: "22",
        name: "Launch",
        status: "ACTIVE",
        effectiveStatus: "CAMPAIGN_PAUSED",
        dailyBudgetMinor: "0",
        lifetimeBudgetMinor: "12345678901234567890",
        billingEvent: "IMPRESSIONS",
        optimizationGoal: "REACH",
        countries: ["US"],
        publisherPlatforms: ["instagram"],
      },
    ],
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
  expect((await call("campaigns", remove)).status).toBe(403);
  expect((await call("ad-sets", remove)).status).toBe(403);
  expect((await call("ads", remove)).status).toBe(403);
  expect(send).toHaveBeenCalledTimes(18);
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

async function managementAttempt() {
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
  const response = await call("start", { mode: "manage" });

  const { url, attemptId, proof } = (await response.json()) as {
    url: string;
    attemptId: string;
    proof: string;
  };
  const target = new URL(url);

  const attempt = { attemptId, proof };
  return {
    response,
    send,
    queue,
    report,
    both,
    writable,
    viewer,
    issued,
    target,
    attempt,
  };
}
async function managedAccount(ids = [account.account_id]) {
  const fixture = await managementAttempt();
  const { queue, issued, both, writable, attempt, target } = fixture;
  const managed = ids.map((id) => ({
    ...writable,
    id: "act_" + id,
    account_id: id,
  }));
  queue(issued, both, ...managed, both);
  const callback = await call("callback", {
    ...attempt,
    state: target.searchParams.get("state"),
    code: "private",
  });
  const complete = await call("complete", {
    ...attempt,
    accountIds: managed.map((item) => item.id),
    completionId: crypto.randomUUID(),
  });
  if (callback.status !== 200 || complete.status !== 200) {
    throw new Error("Failed to prepare the management grant");
  }
  const linked = (await (await call("linked", {})).json()) as {
    accounts: { grantId: string }[];
  };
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
  return { ...fixture, draft, previous, preview, managed };
}

it("requires explicit management consent and rechecks account tasks and scope at completion", async () => {
  const {
    response,
    send,
    queue,
    issued,
    report,
    both,
    writable,
    viewer,
    attempt,
    target,
  } = await managementAttempt();
  expect(response.status).toBe(200);
  expect(target.searchParams.get("scope")).toBe("ads_read,ads_management");
  expect((await call("start", { mode: "admin" })).status).toBe(400);
  expect((await call("start", { mode: "manage" }, "stranger")).status).toBe(
    403
  );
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

  expect(
    (await call("disconnect", { accountId: account.id, grantId: previous }))
      .status
  ).toBe(200);
});

it("validates canonical Meta campaign drafts and rejects stale and tampered grants", async () => {
  const {
    send,
    queue,
    report,
    both,
    writable,
    viewer,
    issued,
    draft,
    previous,
    preview,
  } = await managedAccount();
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
  const key = {
    accountId: draft.accountId,
    grantId: previous,
    revision: result.revision,
  };
  const check = "campaigns/status";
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
  const fresh = (await (await call("linked", {})).json()) as {
    accounts: { grantId: string }[];
  };
  expect(fresh.accounts).toMatchObject([{ mode: "report", id: account.id }]);
  expect(fresh.accounts[0]?.grantId).not.toBe(previous);
  expect((await call(check, key)).status).toBe(403);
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

it("claims a paused revision once, verifies readback and recovers after a lost acknowledgement", async () => {
  const { send, queue, both, writable, viewer, draft, previous, preview } =
    await managedAccount();
  queue(both, writable, { success: true });
  const result = (await (await call(preview, draft)).json()) as {
    revision: string;
  };
  const [endpoint, init] = send.mock.calls.at(-1)!;
  const key = {
    accountId: draft.accountId,
    grantId: previous,
    revision: result.revision,
  };
  const submit = "campaigns/create-paused";
  const check = "campaigns/status";
  const reconcile = "campaigns/reconcile";
  const createDraft = { ...key, action: "CREATE_PAUSED", draft };
  const history = "campaigns/history";
  const historyAccount = { accountId: draft.accountId, grantId: previous };
  expect(await (await call(history, historyAccount)).json()).toEqual({
    items: [],
    nextCursor: null,
  });
  const noWrites = send.mock.calls.length;
  expect((await call(check, { ...key, revision: "0".repeat(64) })).status).toBe(
    403
  );
  expect(await (await call(check, key)).json()).toEqual({
    ...key,
    phase: "previewed",
  });
  expect((await call(submit, createDraft, "stranger")).status).toBe(403);
  expect(
    (await call(submit, { ...createDraft, action: "ACTIVE" })).status
  ).toBe(400);
  expect(
    (
      await call(submit, {
        ...createDraft,
        draft: { ...draft, lifetimeBudgetMinor: "50" },
      })
    ).status
  ).toBe(409);
  expect(send).toHaveBeenCalledTimes(noWrites);
  queue(both, viewer);
  expect((await call(submit, createDraft)).status).toBe(403);
  const readback = pausedReadback(draft);
  queue(both, writable, { id: readback.id }, both, writable, {
    ...readback,
    account_id: "900",
  });
  const uncertain = { ...key, phase: "uncertain" };
  expect(await (await call(submit, createDraft)).json()).toEqual(uncertain);
  const [writeUrl, writeOptions] = send.mock.calls.at(-4)!;
  expect(String(writeUrl)).toBe(String(endpoint));
  expect(writeOptions?.method).toBe("POST");
  const body = new URLSearchParams(String(init?.body));
  body.delete("execution_options");
  expect(String(writeOptions?.body)).toEqual(String(body));
  expect(new URL(String(send.mock.calls.at(-1)![0])).pathname).toBe(
    "/v25.0/888"
  );
  const afterWrite = send.mock.calls.length;
  expect(await (await call(submit, createDraft)).json()).toEqual(uncertain);
  expect(send).toHaveBeenCalledTimes(afterWrite);
  for (const patch of [
    { lifetime_budget: "1" },
    { effective_status: "ACTIVE" },
    { special_ad_category_country: ["CA"] },
    { id: "99" },
  ]) {
    queue(both, writable, { ...readback, ...patch });
    expect(await (await call(reconcile, key)).json()).toEqual(uncertain);
  }
  queue(both, writable, readback);
  const paused = await (await call(reconcile, key)).json();
  expect(paused).toEqual({
    ...key,
    phase: "paused",
    campaignId: "888",
    confirmedAt: expect.any(String),
  });
  const confirmed = send.mock.calls.length;
  expect(await (await call(submit, createDraft)).json()).toEqual(paused);
  expect(await (await call(check, key)).json()).toEqual(paused);
  expect(send).toHaveBeenCalledTimes(confirmed);
  const lostDraft = { ...draft, name: "Lost receipt" };
  queue(both, writable, { success: true });
  const lostPreview = (await (await call(preview, lostDraft)).json()) as {
    revision: string;
  };
  const lostKey = { ...key, revision: lostPreview.revision };
  const lostRequest = { ...createDraft, ...lostKey, draft: lostDraft };
  queue(both, writable);
  let loseReceipt!: () => void;
  send.mockImplementationOnce(
    () =>
      new Promise<Response>((_, reject) => {
        loseReceipt = () => reject(new Error("lost acknowledgement"));
      })
  );
  const pendingCall = call(submit, lostRequest);
  await vi.waitFor(() => expect(loseReceipt).toBeDefined());
  await vi.waitFor(async () =>
    expect(await (await call(check, lostKey)).json()).toEqual({
      ...lostKey,
      phase: "creating",
    })
  );
  expect(await (await call(submit, lostRequest)).json()).toEqual({
    ...lostKey,
    phase: "creating",
  });
  loseReceipt();
  const lost = { ...lostKey, phase: "uncertain" };
  expect(await (await pendingCall).json()).toEqual(lost);
  const lostCount = send.mock.calls.length;
  expect(await (await call(submit, lostRequest)).json()).toEqual(lost);
  expect(await (await call(reconcile, lostKey)).json()).toEqual(lost);
  expect(send).toHaveBeenCalledTimes(lostCount);
  const historyItem = (state: unknown, name: string) => ({
    state,
    name,
    currency: draft.currency,
    lifetimeBudgetMinor: draft.lifetimeBudgetMinor,
    requestedAt: expect.any(String),
  });
  expect(await (await call(history, historyAccount)).json()).toEqual({
    items: [historyItem(lost, lostDraft.name), historyItem(paused, draft.name)],
    nextCursor: null,
  });
  expect(
    await (
      await call(history, { ...historyAccount, after: lostKey.revision })
    ).json()
  ).toEqual({
    items: [historyItem(paused, draft.name)],
    nextCursor: null,
  });
  const old = { ...draft, name: "Expired review" };
  queue(both, writable, { success: true });
  const oldKey = {
    ...historyAccount,
    revision: (
      (await (await call(preview, old)).json()) as { revision: string }
    ).revision,
  };
  await Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE meta_ad_campaigns SET validated_at=clock_timestamp()-interval '16 minutes' WHERE workspace_id=${workspaceId}`;
    }).pipe(Effect.provide(pg))
  );
  expect(
    (await call(submit, { ...oldKey, action: "CREATE_PAUSED", draft: old }))
      .status
  ).toBe(409);
  await Effect.runPromise(retireMetaCredentials().pipe(Effect.provide(pg)));
  expect((await call(check, oldKey)).status).toBe(403);
  expect(await (await call(check, lostKey)).json()).toEqual(lost);
  expect(await (await call(check, key)).json()).toEqual(paused);

  expect((await call("disconnect", historyAccount)).status).toBe(200);

  const replacement = await managedAccount();
  const nextDraft = { ...lostDraft, grantId: replacement.previous };
  expect(nextDraft.grantId).not.toBe(previous);
  replacement.queue(replacement.both, replacement.writable, { success: true });
  const nextPreview = (await (await call(preview, nextDraft)).json()) as {
    revision: string;
  };
  expect(nextPreview.revision).not.toBe(lostKey.revision);
  const callsBefore = replacement.send.mock.calls.length;
  replacement.queue(replacement.both, replacement.writable);
  expect(
    (
      await call(submit, {
        ...lostRequest,
        revision: nextPreview.revision,
        grantId: nextDraft.grantId,
        draft: nextDraft,
      })
    ).status
  ).toBe(409);
  expect(replacement.send).toHaveBeenCalledTimes(callsBefore + 2);
  expect(
    (
      await call("disconnect", {
        ...historyAccount,
        grantId: nextDraft.grantId,
      })
    ).status
  ).toBe(200);
});

function pausedReadback(
  draft: Awaited<ReturnType<typeof managedAccount>>["draft"]
) {
  return {
    id: "888",
    account_id: "42",
    name: draft.name,
    objective: draft.objective,
    lifetime_budget: draft.lifetimeBudgetMinor,
    buying_type: "AUCTION",
    bid_strategy: "LOWEST_COST_WITHOUT_CAP",
    status: "PAUSED",
    effective_status: "PAUSED",
    special_ad_categories: draft.categories,
    special_ad_category_country: draft.categoryCountries,
  };
}

it("binds temporary budget decisions to a freshly checked paused campaign without changing delivery", async () => {
  const { send, queue, both, writable, viewer, draft, preview } =
    await managedAccount();
  queue(both, writable, { success: true });
  const { revision } = (await (await call(preview, draft)).json()) as {
    revision: string;
  };
  const { accountId, grantId, currency, lifetimeBudgetMinor } = draft;
  const key = { revision, accountId, grantId };
  const readback = { ...pausedReadback(draft), id: "889" };
  const review = "campaigns/budget/review";
  const approve = "campaigns/budget/approve";
  const revoke = "campaigns/budget/revoke";
  const terms = {
    ...key,
    currency,
    lifetimeBudgetMinor,
    campaignId: readback.id,
    approvalId: crypto.randomUUID(),
  };
  const request = { ...terms, action: "APPROVE_BUDGET" };
  const undo = {
    ...key,
    approvalId: terms.approvalId,
    action: "REVOKE_BUDGET",
  };
  expect((await call(review, key)).status).toBe(409);
  queue(both, writable, { id: readback.id }, both, writable, readback);
  expect(
    (
      await call("campaigns/create-paused", {
        ...key,
        action: "CREATE_PAUSED",
        draft,
      })
    ).status
  ).toBe(200);
  const audit = "campaigns/budget/audit";
  expect(await (await call(audit, key)).json()).toEqual({
    ...key,
    campaignId: readback.id,
    entries: [],
    nextCursor: null,
  });
  const before = send.mock.calls.length;
  expect(await (await call(review, key)).json()).toMatchObject({
    campaignId: readback.id,
    draft: { lifetimeBudgetMinor },
    latest: null,
  });
  expect((await call(approve, request, "stranger")).status).toBe(403);
  expect((await call(approve, { ...request, action: "ACTIVATE" })).status).toBe(
    400
  );
  for (const patch of [
    { campaignId: "999" },
    { currency: "EUR" },
    { lifetimeBudgetMinor: "9007199254740992" },
  ]) {
    expect((await call(approve, { ...request, ...patch })).status).toBe(409);
  }
  expect(send).toHaveBeenCalledTimes(before);
  queue(both, viewer);
  expect((await call(approve, request)).status).toBe(403);
  for (const patch of [
    { effective_status: "ACTIVE" },
    { lifetime_budget: "1" },
  ]) {
    queue(both, writable, { ...readback, ...patch });
    expect((await call(approve, request)).status).toBe(409);
  }
  queue(both, writable, readback);
  const approved = (await (await call(approve, request)).json()) as {
    approvedBy: string;
  };
  expect(approved).toMatchObject({
    ...terms,
    status: "approved",
    approvedBy: expect.any(String),
    expiresAt: expect.any(String),
  });
  const after = send.mock.calls.length;
  expect(await (await call(approve, request)).json()).toEqual(approved);
  expect(
    (await call(approve, { ...request, approvalId: crypto.randomUUID() }))
      .status
  ).toBe(409);
  expect((await call(revoke, undo, "stranger")).status).toBe(403);
  const revoked = (await (await call(revoke, undo)).json()) as {
    revokedBy: string;
    revokedAt: string;
  };
  expect(revoked).toMatchObject({
    ...terms,
    status: "revoked",
    revokedBy: expect.any(String),
  });
  expect(await (await call(revoke, undo)).json()).toEqual(revoked);
  expect(await (await call(approve, request)).json()).toEqual(revoked);
  expect(send).toHaveBeenCalledTimes(after);
  queue(both, writable, readback);
  const next = { ...request, approvalId: crypto.randomUUID() };
  expect((await call(approve, next)).status).toBe(200);
  await Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE meta_ad_budget_approvals SET approved_at=approved_at-interval '16 minutes',expires_at=expires_at-interval '16 minutes' WHERE workspace_id=${workspaceId} AND approval_id=${next.approvalId}`;
    }).pipe(Effect.provide(pg))
  );
  expect(await (await call(approve, next)).json()).toMatchObject({
    status: "expired",
  });
  expect(await (await call(review, key)).json()).toMatchObject({
    latest: { status: "expired" },
  });
  // Both callers finish their provider checks before either can record a decision.
  const gate = signal();
  let checks = 0;
  send.mockImplementation(async (url) => {
    switch (new URL(String(url)).pathname) {
      case "/v25.0/debug_token":
        return Response.json(both);
      case "/v25.0/act_42":
        return Response.json(writable);
      case "/v25.0/889":
        if (++checks === 2) {
          gate.resolve();
        }
        await gate.promise;
        return Response.json(readback);
      default:
        throw new Error("Unexpected budget read");
    }
  });
  const race = await Promise.all(
    [crypto.randomUUID(), crypto.randomUUID()].map((approvalId) =>
      call(approve, { ...request, approvalId })
    )
  );
  expect(race.map((response) => response.status).sort()).toEqual([200, 409]);
  const winner = await race.find((response) => response.ok)!.json();
  expect(await (await call(review, key)).json()).toMatchObject({
    latest: winner,
  });
  expect(await (await call(revoke, undo)).json()).toEqual(revoked);
  expect(await (await call(review, key)).json()).toMatchObject({
    latest: winner,
  });
  const beforeHistory = send.mock.calls.length;
  expect((await call(audit, key, "stranger")).status).toBe(403);
  expect(
    (await call(audit, { ...key, after: crypto.randomUUID() })).status
  ).toBe(422);
  expect((await call(audit, { ...key, limit: 26 })).status).toBe(400);
  const first = await (await call(audit, { ...key, limit: 2 })).json();
  expect(first).toEqual({
    ...key,
    campaignId: readback.id,
    entries: [
      winner,
      expect.objectContaining({
        approvalId: next.approvalId,
        status: "expired",
      }),
    ],
    nextCursor: next.approvalId,
  });
  expect(
    await (await call(audit, { ...key, after: next.approvalId })).json()
  ).toEqual({
    ...key,
    campaignId: readback.id,
    entries: [revoked],
    nextCursor: null,
  });
  expect(send).toHaveBeenCalledTimes(beforeHistory);
  for (const [, init] of send.mock.calls.slice(before)) {
    expect(init?.method ?? "GET").toBe("GET");
  }
  expect((await call("disconnect", { accountId, grantId })).status).toBe(200);
  expect((await call(audit, key)).status).toBe(403);
  expect((await call(review, key)).status).toBe(403);
  const history = await Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* sql`SELECT approval_id,revoked_by,revoked_at FROM meta_ad_budget_approvals
      WHERE workspace_id=${workspaceId} AND revision=${revision} ORDER BY sequence_id DESC`;
    }).pipe(Effect.provide(pg))
  );
  expect(history).toEqual([
    {
      approvalId: (winner as { approvalId: string }).approvalId,
      revokedBy: approved.approvedBy,
      revokedAt: expect.any(Date),
    },
    { approvalId: next.approvalId, revokedBy: null, revokedAt: null },
    {
      approvalId: terms.approvalId,
      revokedBy: revoked.revokedBy,
      revokedAt: new Date(revoked.revokedAt),
    },
  ]);
});

it("withdraws only budgets for the Meta accounts replaced in a shared grant", async () => {
  const {
    send,
    queue,
    both,
    managed,
    draft: original,
    preview,
  } = await managedAccount(["42", "43", "44"]);
  const approve = async (writable: (typeof managed)[number]) => {
    const draft = { ...original, accountId: writable.id };
    const readback = {
      ...pausedReadback(draft),
      id: "890" + writable.account_id,
      account_id: writable.account_id,
    };
    const { accountId, grantId, currency, lifetimeBudgetMinor } = draft;
    queue(
      both,
      writable,
      { success: true },
      both,
      writable,
      { id: readback.id },
      both,
      writable,
      readback,
      both,
      writable,
      readback
    );
    const { revision } = (await (await call(preview, draft)).json()) as {
      revision: string;
    };
    const key = { revision, accountId, grantId };
    expect(
      (
        await call("campaigns/create-paused", {
          ...key,
          action: "CREATE_PAUSED",
          draft,
        })
      ).status
    ).toBe(200);
    const approvalId = crypto.randomUUID();
    const approval = await call("campaigns/budget/approve", {
      ...key,
      campaignId: readback.id,
      currency,
      lifetimeBudgetMinor,
      approvalId,
      action: "APPROVE_BUDGET",
    });
    expect(approval.status).toBe(200);
    const { approvedBy } = (await approval.json()) as { approvedBy: string };
    const status = () =>
      Effect.runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          return (yield* sql`SELECT revoked_by,revoked_at FROM meta_ad_budget_approvals WHERE workspace_id=${workspaceId} AND approval_id=${approvalId}`)[0];
        }).pipe(Effect.provide(pg))
      );
    expect(
      await (
        await call("disconnect", { accountId, grantId: crypto.randomUUID() })
      ).json()
    ).toEqual({ disconnected: false });
    expect(await status()).toEqual({ revokedBy: null, revokedAt: null });
    return { status, approvedBy };
  };
  const decisions = [];
  for (const writable of managed) {
    decisions.push(await approve(writable));
  }
  send.mockRestore();
  const replacement = await managedAccount(["42", "43"]);
  expect(replacement.draft.grantId).not.toBe(original.grantId);
  for (const decision of decisions.slice(0, 2)) {
    expect(await decision.status()).toEqual({
      revokedBy: decision.approvedBy,
      revokedAt: expect.any(Date),
    });
  }
  expect(await decisions[2]!.status()).toEqual({
    revokedBy: null,
    revokedAt: null,
  });
});
