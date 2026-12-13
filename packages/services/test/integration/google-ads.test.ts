import type { AuthContext } from "@delulu/core";
import { googleAdsTestDatabase } from "@delulu/db/testing/meta-advertising";
import { Effect, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import {
  acceptGoogleAdsCode,
  cancelGoogleAds,
  googleAdsStatus,
  startGoogleAds,
} from "../../src/google-ads-consent";
import {
  completeGoogleAds,
  listGoogleAdsClients,
  listGoogleAdsRoots,
} from "../../src/google-ads-selection";
import {
  installGoogleAdsApp,
  retireGoogleAdsCredentials,
} from "../../src/google-ads-store";
import { IdentityService } from "../../src/identity";
import { advertisingRunner } from "./advertising-fixture";

const { pg, create, drop } = googleAdsTestDatabase();
const run = advertisingRunner(pg);
beforeAll(async () => {
  await run(create);
});
afterAll(async () => {
  await run(drop);
});
afterEach(() => vi.restoreAllMocks());

const app = {
  clientId: "ads-only",
  clientSecret: Redacted.make("private-client"),
  developerToken: Redacted.make("private-developer"),
  redirectUri: "https://ads.example.test/callback",
};
const fixture = Effect.gen(function* () {
  const owner = yield* (yield* IdentityService).resolve({
    sub: crypto.randomUUID(),
  });
  const workspaceId = owner.personalWorkspace!.id;
  const auth: AuthContext = {
    userId: owner.user.id,
    credential: "session",
    scopes: "full",
  };
  yield* installGoogleAdsApp(workspaceId, app);
  const { attemptId, proof, url } = yield* startGoogleAds({
    workspaceId,
    auth,
  });
  return {
    input: { workspaceId, auth, attemptId, proof },
    state: new URL(url).searchParams.get("state")!,
  };
});
const issued = {
  access_token: "private-access",
  refresh_token: "private-refresh",
  token_type: "Bearer",
  expires_in: 3600,
  scope: "https://www.googleapis.com/auth/adwords",
};
const roots = { resourceNames: ["customers/11", "customers/22"] };
const account = {
  id: "22",
  currencyCode: "USD",
  timeZone: "America/New_York",
  testAccount: false,
  manager: false,
  status: "ENABLED",
};
const customer = { ...account, resourceName: "customers/22" };
const profile = { results: [{ customer }] };
const manager = {
  results: [
    {
      customer: {
        ...account,
        id: "11",
        resourceName: "customers/11",
        manager: true,
      },
    },
  ],
};
const hierarchy = {
  results: [
    {
      customerClient: {
        ...account,
        clientCustomer: "customers/22",
        level: "2",
      },
    },
  ],
};
const direct = { customerId: "22", loginCustomerId: null };
const managed = { customerId: "22", loginCustomerId: "11" };
function responses(...values: unknown[]) {
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("Unexpected request"));
  for (const value of values) {
    fetch.mockResolvedValueOnce(Response.json(value));
  }
  return fetch;
}
const snapshot = (id: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* sql<{
      encryptedPayload: string | null;
      phase: string;
    }>`SELECT * FROM google_ad_attempts WHERE id=${id}`;
    return row!;
  });

it("exchanges concurrent callbacks once, encrypts pending secrets and recovers a completed receipt", async () => {
  const { input, state } = await run(fixture);
  const before = await run(snapshot(input.attemptId));
  expect(before.encryptedPayload?.startsWith("v1.")).toBe(true);
  expect(JSON.stringify(before)).not.toContain(input.proof);
  expect(JSON.stringify(before)).not.toContain(state);
  const fetch = responses(issued, roots, manager, hierarchy, profile);
  const exchange = () =>
    run(acceptGoogleAdsCode(input, state, "authorization-code"));
  const results = await Promise.all([exchange(), exchange()]);
  expect(results.map((r) => r.phase)).toContain("selecting");
  expect(await exchange()).toEqual({ phase: "selecting" });
  expect(fetch).toHaveBeenCalledTimes(1);
  const pending = await run(snapshot(input.attemptId));
  expect(pending.encryptedPayload).not.toBe(before.encryptedPayload);
  expect(JSON.stringify(pending)).not.toContain("private-");
  const saved = await run(completeGoogleAds(input, managed));
  expect(saved.receipt).toMatchObject(managed);
  expect(await run(googleAdsStatus(input))).toEqual(saved);
  expect(await exchange()).toEqual(saved);
  expect((await run(snapshot(input.attemptId))).encryptedPayload).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(5);
  expect(await run(Effect.flip(cancelGoogleAds(input)))).toMatchObject({
    reason: "conflict",
  });
});

it("requires original proof, state, workspace and session before exchange", async () => {
  const { input, state } = await run(fixture);
  const other = await run(fixture);
  const fetch = responses();
  for (const bad of [
    { ...input, proof: "wrong" },
    { ...input, workspaceId: other.input.workspaceId, auth: other.input.auth },
    { ...input, auth: { ...input.auth, credential: "apiKey" as const } },
  ]) {
    await run(Effect.flip(acceptGoogleAdsCode(bad, state, "code")));
  }
  await run(Effect.flip(acceptGoogleAdsCode(input, other.state, "code")));
  expect(fetch).not.toHaveBeenCalled();
  expect(await run(googleAdsStatus(input))).toEqual({ phase: "pending" });
});

it("does not replay lost exchanges", async () => {
  const { input, state } = await run(fixture);
  const fetch = responses();
  expect(
    await run(Effect.flip(acceptGoogleAdsCode(input, state, "code")))
  ).toMatchObject({ reason: "uncertain" });
  expect(await run(acceptGoogleAdsCode(input, state, "code"))).toEqual({
    phase: "uncertain",
  });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect((await run(snapshot(input.attemptId))).encryptedPayload).toBeNull();
});

it("cancellation during exchange cannot resurrect credentials", async () => {
  const { input, state } = await run(fixture);
  vi.spyOn(globalThis, "fetch").mockImplementationOnce(async () => {
    await run(cancelGoogleAds(input));
    return Response.json(issued);
  });
  await run(Effect.flip(acceptGoogleAdsCode(input, state, "code")));
  expect(await run(snapshot(input.attemptId))).toMatchObject({
    phase: "cancelled",
    encryptedPayload: null,
  });
});

it("binds manager cursors to the initiating attempt and manager", async () => {
  const { input, state } = await run(fixture);
  const fetch = responses(issued, roots, roots, manager, {
    ...hierarchy,
    nextPageToken: "provider-cursor",
  });
  await run(acceptGoogleAdsCode(input, state, "code"));
  expect(await run(listGoogleAdsRoots(input))).toEqual(["11", "22"]);
  const { nextCursor } = await run(listGoogleAdsClients(input, "11"));
  expect(nextCursor).toBeTruthy();
  expect(nextCursor).not.toContain("provider-cursor");
  await run(Effect.flip(listGoogleAdsClients(input, "33", nextCursor!)));
  expect(fetch).toHaveBeenCalledTimes(5);
});

it("rejects replacing an existing customer and keeps the losing attempt selectable", async () => {
  const { input, state } = await run(fixture);
  responses(issued, roots, profile, issued, roots, profile);
  await run(acceptGoogleAdsCode(input, state, "code"));
  const saved = await run(completeGoogleAds(input, direct));
  const second = await run(startGoogleAds(input));
  const retry = { ...input, attemptId: second.attemptId, proof: second.proof };
  await run(
    acceptGoogleAdsCode(
      retry,
      new URL(second.url).searchParams.get("state")!,
      "code2"
    )
  );
  expect(
    await run(Effect.flip(completeGoogleAds(retry, direct)))
  ).toMatchObject({ reason: "conflict" });
  expect(await run(googleAdsStatus(retry))).toEqual({ phase: "selecting" });
  expect(await run(googleAdsStatus(input))).toEqual(saved);
});

it("clears abandoned attempts and invalidates outstanding consent on app rotation", async () => {
  const { input, state } = await run(fixture);
  const fetch = responses(issued);
  await run(acceptGoogleAdsCode(input, state, "code"));
  await run(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE google_ad_attempts SET expires_at=now() WHERE id=${input.attemptId}`;
    })
  );
  expect(await run(retireGoogleAdsCredentials())).toEqual({
    attempts: 1,
    accounts: 0,
  });
  expect(await run(snapshot(input.attemptId))).toMatchObject({
    phase: "expired",
    encryptedPayload: null,
  });
  const other = await run(fixture);
  await run(installGoogleAdsApp(other.input.workspaceId, app));
  expect(
    await run(acceptGoogleAdsCode(other.input, other.state, "code"))
  ).toEqual({ phase: "cancelled" });
  expect(fetch).toHaveBeenCalledTimes(1);
});
