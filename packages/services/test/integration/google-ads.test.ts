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
  createPausedSearch,
  previewGoogleSearch,
  searchHistory,
  searchStatus,
} from "../../src/google-ads-delivery";
import {
  disconnectGoogleAds,
  listLinkedGoogleAds,
  readLinkedGoogleAds,
} from "../../src/google-ads-grants";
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

const report = {
  level: "campaign",
  since: "2026-01-01",
  until: "2026-01-31",
} as const;
const campaignPage = {
  results: [
    {
      customer,
      campaign: { id: "99" },
      metrics: {
        costMicros: "2300000",
        conversions: 0.125,
        conversionsValue: 0,
      },
    },
  ],
  nextPageToken: "remote-token",
};
async function link(expires = 3600) {
  const { input, state } = await run(fixture);
  const fetch = responses({ ...issued, expires_in: expires }, roots, profile);
  await run(acceptGoogleAdsCode(input, state, "code"));
  const { receipt } = await run(completeGoogleAds(input, direct));
  fetch.mockClear();
  return { input, receipt, fetch };
}
it("uses saved Google credentials, binds report cursors to the grant and query, and separates assets", async () => {
  const { input, receipt, fetch } = await link();
  for (const value of [roots, profile, campaignPage, roots, profile, {}]) {
    fetch.mockResolvedValueOnce(Response.json(value));
  }
  const page = await run(readLinkedGoogleAds(input, receipt, report));
  expect(page).toMatchObject({
    rows: [{ spend: "2.300000", conversions: 0.125, conversionsValue: 0 }],
    account: direct,
  });
  expect(page.nextCursor).toBeTruthy();
  expect(JSON.stringify(page)).not.toContain("private-");
  expect(JSON.stringify(page)).not.toContain("remote-token");
  await run(
    Effect.flip(readLinkedGoogleAds(input, receipt, "assets", page.nextCursor!))
  );
  await run(
    Effect.flip(
      readLinkedGoogleAds(
        input,
        receipt,
        { ...report, since: "2025-12-01" },
        page.nextCursor!
      )
    )
  );
  await run(
    Effect.flip(
      readLinkedGoogleAds(input, receipt, "campaigns", page.nextCursor!)
    )
  );
  await run(
    Effect.flip(
      readLinkedGoogleAds(
        input,
        receipt,
        { ...report, breakdown: "day" },
        page.nextCursor!
      )
    )
  );
  await run(
    Effect.flip(
      readLinkedGoogleAds(input, receipt, "conversionActions", page.nextCursor!)
    )
  );
  expect(fetch).toHaveBeenCalledTimes(3);
  const end = await run(
    readLinkedGoogleAds(input, receipt, report, page.nextCursor!)
  );
  expect(end).toMatchObject({ rows: [], nextCursor: null });
  expect(JSON.parse(String(fetch.mock.calls[5]?.[1]?.body))).toHaveProperty(
    "pageToken",
    "remote-token"
  );
});
it("discards a report disconnected while the provider was responding", async () => {
  const { input, receipt, fetch } = await link();
  expect(
    await run(
      disconnectGoogleAds(input, { ...receipt, grantId: crypto.randomUUID() })
    )
  ).toEqual({ disconnected: false });
  fetch
    .mockResolvedValueOnce(Response.json(roots))
    .mockResolvedValueOnce(Response.json(profile))
    .mockImplementationOnce(async () => {
      expect(await run(disconnectGoogleAds(input, receipt))).toEqual({
        disconnected: true,
      });
      return Response.json(campaignPage);
    });
  expect(
    await run(Effect.flip(readLinkedGoogleAds(input, receipt, report)))
  ).toMatchObject({ reason: "denied" });
  expect(await run(listLinkedGoogleAds(input))).toEqual({
    accounts: [],
    nextCursor: null,
  });
});
it("prevents concurrent refresh, retains the rotated token, and clears a rejected grant", async () => {
  const { input, receipt, fetch } = await link(25);
  fetch
    .mockImplementationOnce(async (_url, init) => {
      expect(new URLSearchParams(String(init?.body)).get("refresh_token")).toBe(
        "private-refresh"
      );
      expect(
        await run(Effect.flip(readLinkedGoogleAds(input, receipt, report)))
      ).toMatchObject({ reason: "conflict" });
      return Response.json({
        ...issued,
        expires_in: 25,
        refresh_token: "rotated",
        access_token: "updated",
      });
    })
    .mockResolvedValueOnce(Response.json(roots))
    .mockResolvedValueOnce(Response.json(profile))
    .mockResolvedValueOnce(Response.json({}))
    .mockResolvedValueOnce(
      Response.json({ error: "invalid_grant" }, { status: 400 })
    );
  await run(readLinkedGoogleAds(input, receipt, report));
  expect(fetch.mock.calls[1]?.[1]?.headers).toHaveProperty(
    "authorization",
    "Bearer updated"
  );
  expect(
    await run(Effect.flip(readLinkedGoogleAds(input, receipt, report)))
  ).toMatchObject({ reason: "denied" });
  expect(
    new URLSearchParams(String(fetch.mock.calls[4]?.[1]?.body)).get(
      "refresh_token"
    )
  ).toBe("rotated");
  expect(await run(listLinkedGoogleAds(input))).toMatchObject({
    accounts: [{ access: "expired" }],
  });
  await run(Effect.flip(readLinkedGoogleAds(input, receipt, report)));
  expect(fetch).toHaveBeenCalledTimes(5);
});
it("blocks foreign workspaces and clears saved tokens after application rotation", async () => {
  const { input, receipt, fetch } = await link();
  const other = await run(fixture);
  await run(Effect.flip(readLinkedGoogleAds(other.input, receipt, report)));
  expect(await run(disconnectGoogleAds(other.input, receipt))).toEqual({
    disconnected: false,
  });
  await run(installGoogleAdsApp(input.workspaceId, app));
  expect(await run(listLinkedGoogleAds(input))).toMatchObject({
    accounts: [{ access: "retired", grantId: receipt.grantId }],
  });
  await run(Effect.flip(readLinkedGoogleAds(input, receipt, report)));
  expect(fetch).not.toHaveBeenCalled();
});
it("refuses a copied credential envelope before any account request", async () => {
  const { input, receipt, fetch } = await link();
  await run(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE google_ad_accounts SET login_customer_id='11' WHERE grant_id=${receipt.grantId}`;
    })
  );
  expect(
    await run(Effect.flip(readLinkedGoogleAds(input, receipt, report)))
  ).toMatchObject({ reason: "invalid" });
  expect(fetch).not.toHaveBeenCalled();
});

async function previewCampaign() {
  const { input, receipt, fetch } = await link();
  for (const value of [roots, profile, {}]) {
    fetch.mockResolvedValueOnce(Response.json(value));
  }
  const { grantId, customerId } = receipt;
  const { revision } = await run(
    previewGoogleSearch(input, {
      customerId,
      grantId,
      name: "Sale",
      currency: "USD",
      totalBudgetMicros: "50000000",
      locationIds: ["2840"],
      languageIds: ["1000"],
      start: "2096-03-01",
      end: "2096-03-07",
      politicalAdvertising: "DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING",
    })
  );
  fetch.mockClear();
  return {
    input,
    fetch,
    key: { customerId, grantId, revision, action: "CREATE_PAUSED" as const },
  };
}

it("claims once under concurrent creation and never redispatches after a crash", async () => {
  const { input, fetch, key } = await previewCampaign();
  let mutations = 0;
  fetch.mockImplementation(async (url) => {
    if (String(url).endsWith(":mutate")) {
      mutations++;
      throw new Error("lost");
    }
    return Response.json(
      String(url).includes("listAccessibleCustomers") ? roots : profile
    );
  });
  await Promise.all([
    run(createPausedSearch(input, key)),
    run(createPausedSearch(input, key)),
  ]);
  expect(mutations).toBe(1);
  expect((await run(searchStatus(input, key))).phase).toBe("uncertain");
  await run(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE google_ad_campaigns SET phase='creating',requested_at=clock_timestamp()-interval '2 minutes' WHERE revision=${key.revision}`;
    })
  );
  fetch.mockClear();
  expect((await run(createPausedSearch(input, key))).phase).toBe("uncertain");
  expect(fetch).not.toHaveBeenCalled();
});

it("refuses expired previews and stored draft changes before contacting Google", async () => {
  const { input, key, fetch } = await previewCampaign();
  await run(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE google_ad_campaigns SET validated_at=clock_timestamp()-interval '16 minutes' WHERE revision=${key.revision}`;
    })
  );
  expect(await run(Effect.flip(createPausedSearch(input, key)))).toMatchObject({
    reason: "conflict",
  });
  await run(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE google_ad_campaigns SET validated_at=clock_timestamp(),draft=draft||'{"totalBudgetMicros":"99999999"}'::jsonb WHERE revision=${key.revision}`;
    })
  );
  expect(await run(Effect.flip(createPausedSearch(input, key)))).toMatchObject({
    reason: "conflict",
  });
  expect(fetch).not.toHaveBeenCalled();
});

it("pages submitted campaigns with tied timestamps and excludes previews", async () => {
  const { input, key, fetch } = await previewCampaign();
  await run(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO google_ad_campaigns(workspace_id,grant_id,customer_id,revision,draft,previewed_by,requested_by,requested_at,phase)
 SELECT workspace_id,grant_id,customer_id,lpad(n::text,64,'0'),draft,previewed_by,previewed_by,statement_timestamp()-interval '5 minutes','creating'
 FROM google_ad_campaigns CROSS JOIN generate_series(1,26) n WHERE revision=${key.revision}`;
    })
  );
  const first = await run(searchHistory(input, key));
  expect(first.entries).toHaveLength(25);
  expect(first.nextCursor).toBe("2".padStart(64, "0"));
  const last = await run(
    searchHistory(input, { ...key, after: first.nextCursor! })
  );
  expect(last.nextCursor).toBeNull();
  expect(last.entries).toHaveLength(1);
  expect(last.entries[0]?.state).toMatchObject({
    phase: "uncertain",
    revision: "1".padStart(64, "0"),
  });
  expect(fetch).not.toHaveBeenCalled();
});

it("binds Google delivery cursors to the inventory kind and checks grant removal", async () => {
  const { input, receipt, fetch } = await link();
  for (const response of [
    roots,
    profile,
    { nextPageToken: "remote-token" },
    roots,
    profile,
    {},
  ]) {
    fetch.mockResolvedValueOnce(Response.json(response));
  }
  const first = await run(readLinkedGoogleAds(input, receipt, "adGroups"));
  expect(first).toMatchObject({ kind: "adGroups", items: [] });
  expect(first.nextCursor).toBeTruthy();
  expect(JSON.stringify(first)).not.toContain("remote-token");
  for (const other of ["campaigns", "ads", "assets"] as const) {
    await run(
      Effect.flip(readLinkedGoogleAds(input, receipt, other, first.nextCursor!))
    );
  }
  expect(fetch).toHaveBeenCalledTimes(3);
  const last = await run(
    readLinkedGoogleAds(input, receipt, "adGroups", first.nextCursor!)
  );
  expect(last).toMatchObject({ items: [], nextCursor: null });
  const body = JSON.parse(String(fetch.mock.calls[5]?.[1]?.body));
  expect(body.pageToken).toBe("remote-token");
  expect(body.query).toContain("FROM ad_group ORDER BY ad_group.id");
  await run(disconnectGoogleAds(input, receipt));
  expect(
    await run(
      Effect.flip(
        readLinkedGoogleAds(input, receipt, "adGroups", first.nextCursor!)
      )
    )
  ).toMatchObject({ reason: "denied" });
  expect(fetch).toHaveBeenCalledTimes(6);
});
