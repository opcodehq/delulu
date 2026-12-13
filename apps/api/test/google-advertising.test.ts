import { GoogleConsentApi } from "@delulu/contracts/google-advertising";
import { googleAdsTestDatabase } from "@delulu/db/testing/meta-advertising";
import { IdentityService } from "@delulu/services";
import { installGoogleAdsApp } from "@delulu/services/private-google-advertising";
import { Effect, Layer, Redacted } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";

import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { GoogleConsentHandlers } from "../src/google-advertising-handlers";

import {
  advertisingBase,
  advertisingCalls,
  cleanupEvidence,
  subjects,
} from "./advertising-fixture";

const { pg, create, drop } = googleAdsTestDatabase();
const base = advertisingBase(pg);
const { handler, dispose } = HttpRouter.toWebHandler(
  HttpApiBuilder.layer(GoogleConsentApi).pipe(
    Layer.provide(GoogleConsentHandlers),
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
      yield* installGoogleAdsApp(id, {
        clientId: "ads-client",
        developerToken: Redacted.make("private-developer"),
        clientSecret: Redacted.make("test-private-secret"),
        redirectUri: "https://app.example.com/ads/google",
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
const { call, start } = advertisingCalls(handler, "google", () => workspaceId);
const manager = {
  id: "11",
  currencyCode: "USD",
  timeZone: "UTC",
  manager: true,
  testAccount: false,
  status: "ENABLED",
};
const customer = {
  ...manager,
  id: "22",
  manager: false,
  resourceName: "customers/22",
};
const roots = { resourceNames: ["customers/11"] };
const profile = {
  results: [{ customer: { ...manager, resourceName: "customers/11" } }],
};
const clients = {
  results: [
    {
      customerClient: {
        ...customer,
        clientCustomer: "customers/22",
        level: "2",
      },
    },
  ],
};
const verify = [roots, profile, clients, { results: [{ customer }] }];
const tokens = {
  access_token: "private-access",
  refresh_token: "private-refresh",
  token_type: "Bearer",
  expires_in: 3600,
  scope: "https://www.googleapis.com/auth/adwords",
};
function replies(...pages: unknown[]) {
  const send = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("Unexpected provider call"));
  for (const page of pages) {
    send.mockResolvedValueOnce(Response.json(page));
  }
  return send;
}
async function ok(name: string, payload: unknown) {
  const response = await call(name, payload);
  const body = await response.text();
  if (response.status !== 200) {
    throw new Error(name + " failed with HTTP " + response.status);
  }
  if (response.headers.get("cache-control") !== "no-store") {
    throw new Error("Missing cache protection");
  }
  if (body.includes("private-")) {
    throw new Error("Sensitive response");
  }
  return JSON.parse(body) as Record<string, unknown>;
}
it("requires the original session, proof and state and rejects extra parameters", async () => {
  const send = replies();
  expect((await call("start", {}, "")).status).toBe(401);
  const { attempt, state, response } = await start();
  if (response.headers.get("cache-control") !== "no-store") {
    throw new Error("Missing cache protection");
  }
  const other = await start();
  expect((await call("status", attempt, "stranger")).status).toBe(403);
  expect(
    (await call("status", { ...attempt, proof: other.attempt.proof })).status
  ).toBe(403);
  const payload = { ...attempt, state, code: "private-code" };
  expect(
    (await call("callback", { ...payload, state: other.state })).status
  ).toBe(403);
  const malformed = await call("callback", {
    ...payload,
    loginCustomerId: "11",
  });
  expect(malformed.status).toBe(400);
  const error = await malformed.text();
  expect(error).not.toContain(attempt.proof);
  expect(error).not.toContain("private-code");
  expect(await ok("cancel", attempt)).toEqual({ phase: "cancelled" });
  expect(await ok("callback", payload)).toEqual({ phase: "cancelled" });
  expect(send).not.toHaveBeenCalled();
});
it("selects a managed customer, recovers the receipt and reports only under the original route", async () => {
  const { attempt, state } = await start();
  const send = replies(
    tokens,
    roots,
    roots,
    profile,
    roots,
    profile,
    clients,
    ...verify,
    ...verify,
    { results: [{ customer, metrics: { costMicros: "0", clicks: "42" } }] },
    ...verify,
    {
      results: [
        {
          asset: {
            id: "33",
            type: "IMAGE",
            resourceName: "customers/22/assets/33",
          },
        },
      ],
    }
  );
  const callback = { ...attempt, state, code: "private-code" };
  expect(await ok("callback", callback)).toEqual({ phase: "selecting" });
  expect(await ok("roots", attempt)).toEqual(["11"]);
  expect(await ok("inspect", { ...attempt, rootId: "11" })).toMatchObject({
    manager: true,
  });
  const route = { customerId: "22", loginCustomerId: "11" };
  expect(await ok("clients", { ...attempt, rootId: "11" })).toMatchObject({
    accounts: [route],
  });
  const completed = await ok("complete", { ...attempt, ...route });
  expect(completed).toMatchObject({ phase: "completed", receipt: route });
  expect(await ok("status", attempt)).toEqual(completed);
  expect(await ok("callback", callback)).toEqual(completed);
  const { grantId } = completed.receipt as { grantId: string };
  expect(await ok("linked", {})).toMatchObject({
    accounts: [{ ...route, grantId, access: "connected" }],
  });
  const selection = { customerId: "22", grantId };
  const report = {
    ...selection,
    since: "2026-01-01",
    until: "2026-01-31",
    level: "account",
  };
  expect(
    (await call("report", { ...report, loginCustomerId: null })).status
  ).toBe(400);
  expect((await call("report", { ...report, pageToken: "raw" })).status).toBe(
    400
  );
  expect(
    (await call("report", { ...report, since: "2026-02-01" })).status
  ).toBe(400);
  expect((await call("report", report, "stranger")).status).toBe(403);
  expect(await ok("report", report)).toMatchObject({
    account: route,
    rows: [{ clicks: "42", impressions: null, spend: "0.000000" }],
  });
  expect(await ok("assets", selection)).toMatchObject({
    assets: [{ id: "33", type: "IMAGE" }],
  });
  expect(await ok("disconnect", selection)).toEqual({ disconnected: true });
  expect((await call("report", report)).status).toBe(403);
  expect(await ok("linked", {})).toEqual({ accounts: [], nextCursor: null });
  expect(send).toHaveBeenCalledTimes(21);
});
it("reports an ambiguous exchange once and exposes only recovery status", async () => {
  const { attempt, state } = await start();
  const send = replies();
  const payload = { ...attempt, state, code: "private-code" };
  const failed = await call("callback", payload);
  expect(failed.status).toBe(409);
  expect(await failed.text()).not.toContain("private-code");
  expect(await ok("callback", payload)).toEqual({ phase: "uncertain" });
  expect(send).toHaveBeenCalledTimes(1);
});

it("retires abandoned Google credentials only on enabled and due maintenance runs", async () => {
  const { attempt } = await start();
  const check = await Effect.runPromise(
    cleanupEvidence("google", attempt.attemptId).pipe(Effect.provide(base))
  );
  expect(check.disabled).toEqual([{ phase: "pending" }]);
  expect(check.first).toEqual([{ phase: "expired" }]);
  expect(check.lease?.lastCompletedAt).toBeInstanceOf(Date);
  expect(check.again).toEqual(check.lease);
});

it("validates only paused Search plans with a bound manager and rejects invalid targeting and execution flags", async () => {
  const { attempt, state } = await start();
  const send = replies(tokens, ...verify, ...verify, {});
  await ok("callback", { ...attempt, state, code: "private-code" });
  const completed = await ok("complete", {
    ...attempt,
    customerId: "22",
    loginCustomerId: "11",
  });
  const { grantId } = completed.receipt as { grantId: string };
  const draft = {
    grantId,
    customerId: "22",
    currency: "USD",
    totalBudgetMicros: "120000000",
    name: "Spring week",
    locationIds: ["2840"],
    languageIds: ["1000"],
    start: "2096-04-01",
    end: "2096-04-07",
    politicalAdvertising: "DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING",
  };
  const path = "campaigns/search/preview";
  for (const patch of [
    { validateOnly: false },
    { locationIds: [] },
    { loginCustomerId: "11" },
    { totalBudgetMicros: "0" },
  ]) {
    expect((await call(path, { ...draft, ...patch })).status).toBe(400);
  }
  expect((await call(path, { ...draft, currency: "EUR" })).status).toBe(422);
  expect((await call(path, draft, "stranger")).status).toBe(403);
  expect(send).toHaveBeenCalledTimes(5);
  const preview = await ok(path, draft);
  expect(preview).toMatchObject({
    draft,
    status: "PAUSED",
    loginCustomerId: "11",
    validationOnly: true,
  });
  expect(preview.revision).toHaveLength(64);
  const validation = send.mock.calls.at(-1)!;
  expect(String(validation[0])).toBe(
    "https://googleads.googleapis.com/v26/customers/22/googleAds:mutate"
  );
  expect(validation[1]?.headers).toHaveProperty("login-customer-id", "11");
  const body = JSON.parse(String(validation[1]?.body));
  expect(body).toMatchObject({ validateOnly: true, partialFailure: false });
  expect(body.mutateOperations).toMatchObject([
    {
      campaignBudgetOperation: {
        create: { totalAmountMicros: "120000000", explicitlyShared: false },
      },
    },
    { campaignOperation: { create: { status: "PAUSED" } } },
    {
      campaignCriterionOperation: {
        create: {
          campaign: "customers/22/campaigns/-2",
          location: { geoTargetConstant: "geoTargetConstants/2840" },
        },
      },
    },
    {
      campaignCriterionOperation: {
        create: {
          campaign: "customers/22/campaigns/-2",
          language: { languageConstant: "languageConstants/1000" },
        },
      },
    },
  ]);
  for (const refused of [
    Response.json({ message: "private-target" }, { status: 400 }),
    Response.json({
      mutateOperationResponses: [
        { campaignResult: { resourceName: "private-result" } },
      ],
    }),
  ]) {
    for (const item of verify) {
      send.mockResolvedValueOnce(Response.json(item));
    }
    send.mockResolvedValueOnce(refused);
    const response = await call(path, draft);
    expect(response.status).toBe(422);
    expect(await response.text()).not.toContain("private-");
  }
  expect(send).toHaveBeenCalledTimes(20);
  await ok("disconnect", { customerId: "22", grantId });
});
