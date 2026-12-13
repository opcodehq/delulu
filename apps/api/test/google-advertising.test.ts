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
