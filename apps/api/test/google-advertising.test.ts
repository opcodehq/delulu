import { GoogleConsentApi } from "@delulu/contracts/google-advertising";
import { googleAdsTestDatabase } from "@delulu/db/testing/meta-advertising";
import { IdentityService } from "@delulu/services";
import { installGoogleAdsApp } from "@delulu/services/private-google-advertising";
import { Effect, Layer, Redacted } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { SqlClient } from "effect/sql";

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  it,
  vi,
} from "vitest";
import { GoogleConsentHandlers } from "../src/google-advertising-handlers";

import {
  advertisingBase,
  advertisingCalls,
  cleanupEvidence,
  signal,
  subjects,
} from "./advertising-fixture";

const { pg, create, drop } = googleAdsTestDatabase();
const identities = { ...subjects };
const base = advertisingBase(pg, identities);
const { handler, dispose } = HttpRouter.toWebHandler(
  HttpApiBuilder.layer(GoogleConsentApi).pipe(
    Layer.provide(GoogleConsentHandlers),
    Layer.provideMerge(base),
    Layer.provide(HttpServer.layerServices)
  )
);
let workspaceId: string;
beforeAll(async () => {
  await Effect.runPromise(create.pipe(Effect.provide(pg)));
});
beforeEach(async () => {
  // Each workflow gets its own grant history and session rate limit.
  identities.owner = "google_owner_" + crypto.randomUUID();
  workspaceId = await Effect.runPromise(
    Effect.gen(function* () {
      const user = yield* (yield* IdentityService).resolve({
        sub: identities.owner,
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
  const group = {
    campaign: {
      id: "13",
      resourceName: "customers/22/campaigns/13",
      status: "PAUSED",
    },
    adGroup: {
      id: "44",
      resourceName: "customers/22/adGroups/44",
      campaign: "customers/22/campaigns/13",
      status: "ENABLED",
      type: "SEARCH_STANDARD",
      cpcBidMicros: "0",
    },
  };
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
    {
      results: [
        {
          customer,
          metrics: {
            costMicros: "0",
            clicks: "42",
            conversions: 0.75,
            conversionsValue: 0,
          },
        },
      ],
    },
    ...verify,
    {
      results: [
        {
          customer,
          segments: { date: "2026-01-03" },
          metrics: { clicks: "1" },
        },
      ],
    },
    ...verify,
    {
      results: [
        {
          conversionAction: {
            resourceName: "customers/22/conversionActions/54",
            id: "54",
            ownerCustomer: "customers/22",
            name: "Purchase",
            type: "UPLOAD_CLICKS",
            status: "ENABLED",
            category: "PURCHASE",
            primaryForGoal: false,
            clickThroughLookbackWindowDays: "30",
            attributionModelSettings: {
              attributionModel: "GOOGLE_ADS_LAST_CLICK",
            },
            tagSnippets: ["private"],
          },
        },
      ],
    },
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
    },
    ...verify,
    {
      results: [
        {
          campaign: {
            id: "123",
            resourceName: "customers/22/campaigns/123",
            name: "Summer",
            status: "PAUSED",
            advertisingChannelType: "SEARCH",
            campaignBudget: "customers/22/campaignBudgets/66",
          },
          campaignBudget: {
            resourceName: "customers/22/campaignBudgets/66",
            period: "DAILY",
            amountMicros: "9007199254740993",
            explicitlyShared: true,
          },
        },
      ],
    },
    ...verify,
    { results: [group] },
    ...verify,
    {
      results: [
        {
          ...group,
          adGroupAd: {
            resourceName: "customers/22/adGroupAds/44~55",
            adGroup: group.adGroup.resourceName,
            status: "ENABLED",
            ad: {
              id: "55",
              type: "RESPONSIVE_SEARCH_AD",
              finalUrls: ["private"],
            },
            policySummary: {
              approvalStatus: "APPROVED",
              reviewStatus: "REVIEWED",
            },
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
    rows: [
      {
        clicks: "42",
        impressions: null,
        spend: "0.000000",
        conversions: 0.75,
        conversionsValue: 0,
      },
    ],
  });
  expect((await call("report", { ...report, breakdown: "hour" })).status).toBe(
    400
  );
  expect(await ok("report", { ...report, breakdown: "day" })).toMatchObject({
    breakdown: "day",
    account: route,
    rows: [{ date: "2026-01-03", clicks: "1" }],
  });
  const actions = "conversion-actions";
  expect((await call(actions, selection, "stranger")).status).toBe(403);
  expect(
    (await call(actions, { ...selection, loginCustomerId: "11" })).status
  ).toBe(400);
  const inventoryPage = await ok(actions, selection);
  expect(inventoryPage).toMatchObject({
    account: route,
    conversionActions: [
      {
        id: "54",
        ownerCustomerId: "22",
        name: "Purchase",
        type: "UPLOAD_CLICKS",
        primaryForGoal: false,
        clickThroughLookbackWindowDays: "30",
        viewThroughLookbackWindowDays: null,
        attributionModel: "GOOGLE_ADS_LAST_CLICK",
      },
    ],
  });
  expect(JSON.stringify(inventoryPage)).not.toContain("private");
  expect(await ok("assets", selection)).toMatchObject({
    assets: [{ id: "33", type: "IMAGE" }],
  });
  expect((await call("campaigns", selection, "stranger")).status).toBe(403);
  expect((await call("campaigns", report)).status).toBe(400);
  expect(
    (await call("campaigns", { ...selection, loginCustomerId: "11" })).status
  ).toBe(400);
  expect(await ok("campaigns", selection)).toMatchObject({
    account: route,
    campaigns: [
      {
        id: "123",
        name: "Summer",
        status: "PAUSED",
        channel: "SEARCH",
        budget: {
          id: "66",
          period: "DAILY",
          amountMicros: "9007199254740993",
          totalAmountMicros: null,
          shared: true,
        },
      },
    ],
    nextCursor: null,
  });
  const groups = { ...selection, kind: "adGroups" };
  const ads = { ...selection, kind: "ads" };
  const settings = "delivery-settings";
  expect((await call(settings, groups, "stranger")).status).toBe(403);
  expect(
    (await call(settings, { ...groups, since: "2026-01-01" })).status
  ).toBe(400);
  expect((await call(settings, { ...ads, loginCustomerId: "11" })).status).toBe(
    400
  );
  expect(await ok(settings, groups)).toMatchObject({
    account: route,
    kind: "adGroups",
    items: [
      {
        campaignId: "13",
        campaignStatus: "PAUSED",
        groupId: "44",
        groupStatus: "ENABLED",
        groupType: "SEARCH_STANDARD",
        cpcBidMicros: "0",
        ad: null,
      },
    ],
  });
  const inventory = await ok(settings, ads);
  expect(inventory).toMatchObject({
    account: route,
    kind: "ads",
    items: [
      {
        groupId: "44",
        ad: {
          id: "55",
          type: "RESPONSIVE_SEARCH_AD",
          status: "ENABLED",
          approvalStatus: "APPROVED",
          reviewStatus: "REVIEWED",
        },
      },
    ],
  });
  expect(JSON.stringify(inventory)).not.toContain("private");
  expect(await ok("disconnect", selection)).toEqual({ disconnected: true });
  expect((await call("report", report)).status).toBe(403);
  expect(await ok("linked", {})).toEqual({ accounts: [], nextCursor: null });
  expect((await call("campaigns", selection)).status).toBe(403);
  expect((await call(settings, ads)).status).toBe(403);
  expect((await call(actions, selection)).status).toBe(403);
  expect(send).toHaveBeenCalledTimes(46);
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

it.each([
  "accepted",
  "lost",
  "foreign",
  "delayed",
])("claims a paused campaign once and verifies a %s response", async (outcome) => {
  const { attempt, state } = await start();
  const send = replies(tokens, ...verify, ...verify, {});
  await ok("callback", { ...attempt, state, code: "private-code" });
  const completed = await ok("complete", {
    ...attempt,
    customerId: "22",
    loginCustomerId: "11",
  });
  const { grantId } = completed.receipt as { grantId: string };
  const creative = {
    name: "Core searches",
    cpcBidMicros: "1500000",
    keywords: [
      { text: "summer travel", matchType: "EXACT" },
      { text: "summer trips", matchType: "PHRASE" },
    ],
    finalUrl: "https://example.com/trips",
    headlines: ["Plan Your Trip", "Summer Trips", "Explore Outdoors"],
    descriptions: [
      "Explore our summer destinations.",
      "Choose dates for your next trip.",
    ],
  };
  const full = outcome !== "foreign";
  const draft = {
    grantId,
    customerId: "22",
    currency: "USD",
    totalBudgetMicros: "120000000",
    ...(full ? { adGroup: creative } : {}),
    name: "Summer's promotion",
    locationIds: ["2840"],
    languageIds: ["1000"],
    start: "2096-04-01",
    end: "2096-04-07",
    politicalAdvertising: "DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING",
  };
  const base = "campaigns/search/";
  const preview = await ok(base + "preview", draft);
  const key = { customerId: "22", grantId, revision: preview.revision };
  const action = { ...key, action: "CREATE_PAUSED" };
  const createPath = base + "create-paused";
  const selection = { grantId, customerId: "22" };
  expect(await ok(base + "history", selection)).toEqual({
    entries: [],
    nextCursor: null,
  });
  expect((await call(base + "history", selection, "stranger")).status).toBe(
    403
  );
  expect(await ok(base + "status", key)).toEqual({
    ...key,
    phase: "previewed",
  });
  expect((await call(createPath, key)).status).toBe(400);
  expect(
    (await call(createPath, { ...action, totalBudgetMicros: "1" })).status
  ).toBe(400);
  expect((await call(createPath, action, "stranger")).status).toBe(403);
  expect(send).toHaveBeenCalledTimes(10);
  const budget = "customers/22/campaignBudgets/99";
  const campaignId = String(
    80 + ["accepted", "lost", "foreign", "delayed"].indexOf(outcome)
  );
  const campaign = "customers/22/campaigns/" + campaignId;
  const receipt = {
    mutateOperationResponses: [
      { campaignBudgetResult: { resourceName: budget } },
      {
        campaignResult: {
          resourceName:
            outcome === "foreign"
              ? "customers/33/campaigns/" + campaignId
              : campaign,
        },
      },
      ...["1", "2"].map((id) => ({
        campaignCriterionResult: {
          resourceName:
            "customers/22/campaignCriteria/" + campaignId + "~" + id,
        },
      })),
      ...(full
        ? [
            { adGroupResult: { resourceName: "customers/22/adGroups/51" } },
            ...["1", "2"].map((id) => ({
              adGroupCriterionResult: {
                resourceName: "customers/22/adGroupCriteria/51~" + id,
              },
            })),
            {
              adGroupAdResult: {
                resourceName: "customers/22/adGroupAds/51~44",
              },
            },
          ]
        : []),
    ],
  };
  const match = {
    campaign: {
      id: campaignId,
      resourceName: campaign,
      name: preview.providerName,
      campaignBudget: budget,
      status: "PAUSED",
      advertisingChannelType: "SEARCH",
      biddingStrategyType: "MANUAL_CPC",
      startDateTime: draft.start + " 00:00:00",
      endDateTime: draft.end + " 23:59:59",
      containsEuPoliticalAdvertising: draft.politicalAdvertising,
      networkSettings: {
        targetGoogleSearch: true,
        targetSearchNetwork: false,
        targetContentNetwork: false,
        targetPartnerSearchNetwork: false,
      },
      geoTargetTypeSetting: { positiveGeoTargetType: "PRESENCE" },
    },
    campaignBudget: {
      resourceName: budget,
      explicitlyShared: false,
      period: "CUSTOM_PERIOD",
      deliveryMethod: "STANDARD",
      totalAmountMicros: draft.totalBudgetMicros,
    },
  };
  const targets = [
    {
      type: "LOCATION",
      location: { geoTargetConstant: "geoTargetConstants/2840" },
    },
    {
      type: "LANGUAGE",
      language: { languageConstant: "languageConstants/1000" },
    },
  ].map((target) => ({
    campaign: { id: campaignId },
    campaignCriterion: { ...target, negative: false, status: "ENABLED" },
  }));
  const child = { campaign: { id: campaignId }, adGroup: { id: "51" } };
  const groupPage = {
    results: [
      {
        ...child,
        adGroup: {
          id: "51",
          type: "SEARCH_STANDARD",
          name: creative.name,
          cpcBidMicros: creative.cpcBidMicros,
          status: "ENABLED",
        },
      },
    ],
  };
  const keywordPage = {
    results: creative.keywords.map((keyword) => ({
      ...child,
      adGroupCriterion: {
        keyword,
        status: "ENABLED",
        type: "KEYWORD",
        negative: false,
        effectiveCpcBidMicros: creative.cpcBidMicros,
      },
    })),
  };
  const ad = {
    type: "RESPONSIVE_SEARCH_AD",
    finalUrls: [creative.finalUrl],
    responsiveSearchAd: {
      headlines: creative.headlines.map((text) => ({ text })),
      descriptions: creative.descriptions.map((text) => ({ text })),
    },
  };
  const adPage = {
    results: [{ ...child, adGroupAd: { status: "ENABLED", ad } }],
  };
  const children = full ? [groupPage, keywordPage, adPage] : [];
  const queue = (...pages: unknown[]) => {
    for (const page of pages) {
      send.mockResolvedValueOnce(Response.json(page));
    }
  };
  queue(...verify);
  if (outcome === "lost") {
    send.mockRejectedValueOnce(new Error("lost response"));
  } else {
    queue(receipt);
  }
  if (outcome === "accepted") {
    queue({ results: [match] }, { results: targets }, ...children);
  }
  if (outcome === "delayed") {
    queue({ results: [] });
  }
  const result = await ok(createPath, action);
  expect(JSON.parse(String(send.mock.calls[14]?.[1]?.body))).toEqual({
    ...JSON.parse(String(send.mock.calls[9]?.[1]?.body)),
    validateOnly: false,
  });
  const count = send.mock.calls.length;
  expect(await ok(createPath, action)).toEqual(result);
  expect(send).toHaveBeenCalledTimes(count);
  if (outcome !== "accepted") {
    expect(result).toEqual({ ...key, phase: "uncertain" });
    if (outcome === "delayed") {
      queue(...verify, {
        results: [
          {
            ...match,
            campaign: {
              ...match.campaign,
              id: "66",
              resourceName: "customers/22/campaigns/66",
            },
          },
        ],
      });
      expect(await ok(base + "reconcile", key)).toEqual(result);
    }
    for (const pages of [
      [{ results: [] }],
      [{ results: [match, match] }],
      [{ results: [match], nextPageToken: "more" }],
      [
        {
          results: [
            {
              ...match,
              campaignBudget: {
                ...match.campaignBudget,
                totalAmountMicros: "1",
              },
            },
          ],
        },
      ],
      [
        {
          results: [
            { ...match, campaign: { ...match.campaign, status: "ENABLED" } },
          ],
        },
      ],
      [{ results: [match] }, { results: [targets[0], targets[0]] }],
      [
        {
          results: [
            {
              ...match,
              campaign: {
                ...match.campaign,
                trackingUrlTemplate: "https://redirect.example.com",
              },
            },
          ],
        },
      ],
      [
        { results: [match] },
        {
          results: targets.map((item) => ({
            ...item,
            campaignCriterion: { ...item.campaignCriterion, bidModifier: 2 },
          })),
        },
      ],
      [{ results: [match] }, { results: targets.slice(1) }],
    ]) {
      queue(...verify, ...pages);
      expect(await ok(base + "reconcile", key)).toEqual(result);
    }
    if (outcome === "lost") {
      for (const altered of [
        [{ results: [...groupPage.results, ...groupPage.results] }],
        [groupPage, { results: keywordPage.results.slice(0, 1) }],
        [
          groupPage,
          keywordPage,
          { results: [...adPage.results, ...adPage.results] },
        ],
        [
          groupPage,
          {
            results: keywordPage.results.map((item) => ({
              ...item,
              adGroupCriterion: {
                ...item.adGroupCriterion,
                effectiveCpcBidMicros: "9999999",
              },
            })),
          },
        ],
        [
          groupPage,
          keywordPage,
          {
            results: [
              {
                ...child,
                adGroupAd: {
                  status: "ENABLED",
                  ad: {
                    ...ad,
                    responsiveSearchAd: {
                      ...ad.responsiveSearchAd,
                      headlines: [{ text: "Changed" }],
                    },
                  },
                },
              },
            ],
          },
        ],
        [groupPage, keywordPage, { ...adPage, nextPageToken: "more" }],
      ]) {
        queue(
          ...verify,
          { results: [match] },
          { results: targets },
          ...altered
        );
        expect(await ok(base + "reconcile", key)).toEqual(result);
      }
    }
    queue(...verify, { results: [match] }, { results: targets }, ...children);
  }
  const confirmed = await ok(base + "reconcile", key);
  expect(confirmed).toMatchObject({
    ...key,
    phase: "paused",
    campaignId,
    budgetId: "99",
  });
  expect(await ok(createPath, action)).toEqual(confirmed);
  expect(await ok(base + "status", key)).toEqual(confirmed);
  expect(await ok(base + "history", selection)).toMatchObject({
    entries: [{ name: draft.name, state: confirmed }],
    nextCursor: null,
  });
  expect(
    await ok(base + "history", { ...selection, after: key.revision })
  ).toEqual({ entries: [], nextCursor: null });
  if (!full) {
    const before = send.mock.calls.length;
    expect(
      (
        await call(base + "spend/approve", {
          ...key,
          campaignId,
          budgetId: "99",
          approvalId: crypto.randomUUID(),
          currency: "USD",
          totalBudgetMicros: draft.totalBudgetMicros,
          action: "APPROVE_SPEND",
        })
      ).status
    ).toBe(409);
    expect(send).toHaveBeenCalledTimes(before);
  }
  if (outcome === "accepted") {
    const spend = base + "spend/";
    const audit = spend + "audit";
    const approvals = { ...key, kind: "approvals" };
    const changes = { ...key, kind: "changes" };
    const startReads = send.mock.calls.length;
    expect(await ok(audit, approvals)).toEqual({
      ...key,
      campaignId,
      budgetId: "99",
      kind: "approvals",
      entries: [],
      nextCursor: null,
    });
    expect(await ok(audit, changes)).toEqual({
      ...key,
      campaignId,
      budgetId: "99",
      kind: "changes",
      entries: [],
      nextCursor: null,
    });
    expect((await call(audit, changes, "stranger")).status).toBe(403);
    expect(
      (await call(audit, { ...approvals, grantId: crypto.randomUUID() })).status
    ).toBe(403);
    expect(
      (await call(audit, { ...changes, after: crypto.randomUUID() })).status
    ).toBe(422);
    expect(send).toHaveBeenCalledTimes(startReads);
    const approvalId = crypto.randomUUID();
    const terms = {
      ...key,
      campaignId,
      budgetId: "99",
      currency: draft.currency,
      totalBudgetMicros: draft.totalBudgetMicros,
      approvalId,
    };
    const approve = { ...terms, action: "APPROVE_SPEND" };
    const revoke = { ...key, approvalId, action: "REVOKE_SPEND" };
    const before = send.mock.calls.length;
    expect(await ok(spend + "review", key)).toMatchObject({
      draft,
      latest: null,
      campaignId,
      budgetId: "99",
      loginCustomerId: "11",
    });
    expect((await call(spend + "approve", terms)).status).toBe(400);
    expect(
      (await call(spend + "approve", { ...approve, activate: true })).status
    ).toBe(400);
    expect((await call(spend + "approve", approve, "stranger")).status).toBe(
      403
    );
    for (const patch of [
      { currency: "EUR" },
      { totalBudgetMicros: "1" },
      { campaignId: "999" },
      { budgetId: "999" },
    ]) {
      expect(
        (await call(spend + "approve", { ...approve, ...patch })).status
      ).toBe(409);
    }
    expect(send).toHaveBeenCalledTimes(before);
    queue(...verify, {
      results: [
        {
          ...match,
          campaignBudget: { ...match.campaignBudget, totalAmountMicros: "1" },
        },
      ],
    });
    expect((await call(spend + "approve", approve)).status).toBe(422);
    expect(await ok(spend + "review", key)).toMatchObject({ latest: null });
    queue(...verify, { results: [match] }, { results: targets }, ...children);
    const approved = await ok(spend + "approve", approve);
    expect(approved).toMatchObject({
      ...terms,
      status: "approved",
      revokedAt: null,
      revokedBy: null,
    });
    expect(
      Date.parse(String(approved.expiresAt)) -
        Date.parse(String(approved.approvedAt))
    ).toBe(900_000);
    const after = send.mock.calls.length;
    expect(await ok(spend + "approve", approve)).toEqual(approved);
    expect(
      (
        await call(spend + "approve", {
          ...approve,
          approvalId: crypto.randomUUID(),
        })
      ).status
    ).toBe(409);
    expect(await ok(spend + "review", key)).toMatchObject({ latest: approved });
    expect((await call(spend + "revoke", revoke, "stranger")).status).toBe(403);
    const revoked = await ok(spend + "revoke", revoke);
    expect(revoked).toMatchObject({
      ...terms,
      status: "revoked",
      revokedBy: approved.approvedBy,
    });
    expect(await ok(spend + "revoke", revoke)).toEqual(revoked);
    expect(await ok(spend + "approve", approve)).toEqual(revoked);
    expect(await ok(spend + "review", key)).toMatchObject({ latest: revoked });
    expect(send).toHaveBeenCalledTimes(after);
    const mutations: unknown[] = [];
    let remoteStatus = "PAUSED";
    let loseReply = true;
    const dispatched = signal();
    const resume = signal();
    let drift = false;
    let changeDestination = false;
    send.mockImplementation(async (url, init) => {
      if (String(url).endsWith(":mutate")) {
        const payload = JSON.parse(String(init?.body));
        mutations.push(payload);
        if (mutations.length === 1) {
          dispatched.resolve();
          await resume.promise;
        }
        remoteStatus =
          payload.mutateOperations[0].campaignOperation.update.status;
        if (loseReply) {
          throw new Error("Provider applied change but response was lost");
        }
        return Response.json({
          mutateOperationResponses: [
            { campaignResult: { resourceName: campaign } },
          ],
        });
      }
      if (String(url).endsWith(":listAccessibleCustomers")) {
        return Response.json(roots);
      }
      const query = JSON.parse(String(init?.body)).query;
      if (query.includes(" FROM customer_client")) {
        return Response.json(clients);
      }
      if (query.endsWith(" FROM customer")) {
        return Response.json(
          String(url).includes("/11/") ? profile : { results: [{ customer }] }
        );
      }
      if (query.includes("FROM ad_group WHERE")) {
        return Response.json(groupPage);
      }
      if (query.includes("FROM ad_group_criterion WHERE")) {
        return Response.json(keywordPage);
      }
      if (query.includes("FROM ad_group_ad WHERE")) {
        return Response.json(
          changeDestination
            ? {
                results: [
                  {
                    ...child,
                    adGroupAd: {
                      status: "ENABLED",
                      ad: { ...ad, finalUrls: ["https://other.example.com"] },
                    },
                  },
                ],
              }
            : adPage
        );
      }
      if (query.includes("FROM campaign_criterion")) {
        return Response.json({ results: targets });
      }
      if (query.includes("FROM campaign WHERE")) {
        return Response.json({
          results: [
            {
              ...match,
              campaign: { ...match.campaign, status: remoteStatus },
              campaignBudget: {
                ...match.campaignBudget,
                totalAmountMicros: drift ? "1" : draft.totalBudgetMicros,
              },
            },
          ],
        });
      }
      throw new Error("Unexpected provider command");
    });
    const next = { ...approve, approvalId: crypto.randomUUID() };
    const [first, second] = await Promise.all([
      ok(spend + "approve", next),
      ok(spend + "approve", next),
    ]);
    expect(first).toEqual(second);
    expect(first.status).toBe("approved");
    expect(await ok(spend + "revoke", revoke)).toEqual(revoked);
    expect(await ok(spend + "review", key)).toMatchObject({ latest: first });
    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE google_ad_spend_approvals SET approved_at=approved_at-interval '20 minutes',expires_at=expires_at-interval '20 minutes' WHERE workspace_id=${workspaceId} AND revision=${key.revision}`;
      }).pipe(Effect.provide(pg))
    );
    const expired = await ok(spend + "approve", next);
    expect(expired).toMatchObject({
      approvalId: next.approvalId,
      status: "expired",
    });
    const race = await Promise.all(
      [crypto.randomUUID(), crypto.randomUUID()].map((id) =>
        call(spend + "approve", { ...approve, approvalId: id })
      )
    );
    expect(race.map((response) => response.status).sort()).toEqual([200, 409]);
    expect(await ok(base + "status", key)).toEqual(confirmed);
    const winning = (await race.find((response) => response.ok)!.json()) as {
      approvalId: string;
    };
    const activate = {
      ...terms,
      approvalId: winning.approvalId,
      action: "ACTIVATE",
    };
    const stop = {
      ...key,
      campaignId,
      changeId: crypto.randomUUID(),
      action: "PAUSE",
    };
    const reads = send.mock.calls.length;
    expect((await call(base + "activate", activate, "stranger")).status).toBe(
      403
    );
    expect(
      (
        await call(base + "activate", {
          ...activate,
          approvalId: next.approvalId,
        })
      ).status
    ).toBe(409);
    expect(
      (await call(base + "activate", { ...activate, approvalId })).status
    ).toBe(409);
    expect(
      (await call(base + "activate", { ...activate, totalBudgetMicros: "1" }))
        .status
    ).toBe(409);
    expect(
      (await call(base + "activate", { ...activate, action: "PAUSE" })).status
    ).toBe(400);
    expect(send).toHaveBeenCalledTimes(reads);
    drift = true;
    expect((await call(base + "activate", activate)).status).toBe(422);
    expect(mutations).toHaveLength(0);
    drift = false;
    changeDestination = true;
    expect((await call(base + "activate", activate)).status).toBe(422);
    expect(mutations).toHaveLength(0);
    changeDestination = false;
    const sending = ok(base + "activate", activate);
    try {
      await Promise.race([dispatched.promise, sending]);
      expect(await ok(base + "activate", activate)).toMatchObject({
        phase: "activating",
        changeId: winning.approvalId,
      });
      expect(mutations).toHaveLength(1);
    } finally {
      resume.resolve();
    }
    const lost = await sending;
    expect(await ok(audit, changes)).toMatchObject({
      entries: [
        {
          changeId: winning.approvalId,
          approvalId: winning.approvalId,
          desiredStatus: "ENABLED",
          requestedBy: approved.approvedBy,
          confirmedAt: null,
          confirmedBy: null,
        },
      ],
    });
    expect(lost).toMatchObject({
      phase: "activation_uncertain",
      changeId: winning.approvalId,
      campaignId,
    });
    expect(await ok(base + "activate", activate)).toEqual(lost);
    expect(await ok(base + "history", selection)).toMatchObject({
      entries: [{ state: lost }],
    });
    expect(
      await ok(spend + "revoke", { ...revoke, approvalId: winning.approvalId })
    ).toMatchObject({ status: "used" });
    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE google_ad_campaigns SET phase='activating',changed_at=clock_timestamp()-interval '2 minutes' WHERE workspace_id=${workspaceId} AND revision=${key.revision}`;
      }).pipe(Effect.provide(pg))
    );
    expect(await ok(base + "status", key)).toEqual(lost);
    const lookup = { ...key, campaignId, changeId: winning.approvalId };
    expect(
      await ok(base + "change/reconcile", {
        ...lookup,
        changeId: crypto.randomUUID(),
      })
    ).toEqual(lost);
    expect(await ok(base + "change/reconcile", lookup)).toMatchObject({
      phase: "enabled",
      campaignId,
    });
    expect((await call(base + "pause", stop, "stranger")).status).toBe(403);
    drift = true;
    const stopping = await ok(base + "pause", stop);
    expect(stopping).toMatchObject({
      phase: "pause_uncertain",
      changeId: stop.changeId,
    });
    expect(await ok(base + "pause", stop)).toEqual(stopping);
    const paused = await ok(base + "change/reconcile", {
      ...lookup,
      changeId: stop.changeId,
    });
    expect(paused).toMatchObject({ phase: "paused", campaignId });
    expect(await ok(base + "activate", activate)).toEqual(paused);
    expect(await ok(spend + "review", key)).toMatchObject({
      latest: { status: "used" },
    });
    drift = false;
    loseReply = false;
    const renewed = { ...approve, approvalId: crypto.randomUUID() };
    await ok(spend + "approve", renewed);
    expect(
      await ok(base + "activate", {
        ...activate,
        approvalId: renewed.approvalId,
      })
    ).toMatchObject({ phase: "enabled" });
    expect(
      await ok(base + "pause", { ...stop, changeId: crypto.randomUUID() })
    ).toMatchObject({ phase: "paused" });
    const auditReads = send.mock.calls.length;
    const decisionPage = await ok(audit, { ...approvals, limit: 2 });
    expect(decisionPage).toMatchObject({
      entries: [
        { approvalId: renewed.approvalId, status: "used" },
        { approvalId: winning.approvalId, status: "used" },
      ],
      nextCursor: winning.approvalId,
    });
    expect(
      await ok(audit, { ...approvals, after: decisionPage.nextCursor })
    ).toMatchObject({
      entries: [
        expired,
        { approvalId, status: "revoked", revokedBy: approved.approvedBy },
      ],
      nextCursor: null,
    });
    const changePage = await ok(audit, { ...changes, limit: 2 });
    expect(changePage).toMatchObject({
      entries: [
        { desiredStatus: "PAUSED", approvalId: null },
        { desiredStatus: "ENABLED", approvalId: renewed.approvalId },
      ],
      nextCursor: renewed.approvalId,
    });
    expect(
      await ok(audit, { ...changes, after: changePage.nextCursor })
    ).toMatchObject({
      entries: [
        {
          changeId: stop.changeId,
          desiredStatus: "PAUSED",
          confirmedBy: approved.approvedBy,
        },
        {
          changeId: winning.approvalId,
          desiredStatus: "ENABLED",
          confirmedAt: expect.any(String),
        },
      ],
      nextCursor: null,
    });
    expect(send).toHaveBeenCalledTimes(auditReads);
    const unused = { ...approve, approvalId: crypto.randomUUID() };
    expect(await ok(spend + "approve", unused)).toMatchObject({
      status: "approved",
    });
    expect(
      await ok("disconnect", { customerId: "22", grantId: crypto.randomUUID() })
    ).toEqual({ disconnected: false });
    expect(await ok(spend + "review", key)).toMatchObject({
      latest: { status: "approved", approvalId: unused.approvalId },
    });
    expect(await ok("disconnect", { customerId: "22", grantId })).toEqual({
      disconnected: true,
    });
    const history = await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql`SELECT approval_id,revoked_by,revoked_at,used_at FROM google_ad_spend_approvals
        WHERE workspace_id=${workspaceId} AND revision=${key.revision} ORDER BY approved_at DESC`;
      }).pipe(Effect.provide(pg))
    );
    expect(history).toContainEqual({
      approvalId: unused.approvalId,
      revokedBy: approved.approvedBy,
      revokedAt: expect.any(Date),
      usedAt: null,
    });
    expect(
      history.filter((row) => row.usedAt !== null && row.revokedAt === null)
    ).toHaveLength(2);
    expect(history).toContainEqual({
      approvalId: next.approvalId,
      revokedBy: null,
      revokedAt: null,
      usedAt: null,
    });
    expect(mutations).toEqual(
      ["ENABLED", "PAUSED", "ENABLED", "PAUSED"].map((status) => ({
        partialFailure: false,
        validateOnly: false,
        mutateOperations: [
          {
            campaignOperation: {
              updateMask: "status",
              update: { resourceName: campaign, status },
            },
          },
        ],
      }))
    );
  }
  expect(
    send.mock.calls.filter(([url]) => String(url).endsWith(":mutate"))
  ).toHaveLength(outcome === "accepted" ? 6 : 2);
  expect(JSON.stringify(send.mock.calls.slice(15))).not.toContain("Summer");
  await ok("disconnect", { customerId: "22", grantId });
  expect((await call(base + "status", key)).status).toBe(403);
  expect(
    (await call(base + "spend/audit", { ...key, kind: "changes" })).status
  ).toBe(403);
});

const conversionAction = {
  resourceName: "customers/22/conversionActions/54",
  id: "54",
  ownerCustomer: "customers/22",
  category: "PURCHASE",
  type: "UPLOAD_CLICKS",
  status: "ENABLED",
};
const actionPage = { results: [{ conversionAction }] };
const validateEvent = "conversions/validate";
const submitEvent = "conversions/submit";
const eventStatus = "conversions/status";
async function measurementAccount(measurement = true, direct = false) {
  const started = await ok("start", measurement ? { measurement: true } : {});
  const url = new URL(String(started.url));
  const dataScope = "https://www.googleapis.com/auth/datamanager";
  const scope = measurement ? tokens.scope + " " + dataScope : tokens.scope;
  if (url.searchParams.get("scope") !== scope) {
    throw new Error("Unexpected consent scope");
  }
  const attempt = { attemptId: started.attemptId, proof: started.proof };
  const route = direct
    ? [{ resourceNames: ["customers/22"] }, { results: [{ customer }] }]
    : verify;
  const send = replies(
    { ...tokens, scope, expires_in: direct ? 25 : 3600 },
    ...route
  );
  await ok("callback", {
    ...attempt,
    state: url.searchParams.get("state"),
    code: "private-code",
  });
  const saved = await ok("complete", {
    ...attempt,
    customerId: "22",
    loginCustomerId: direct ? null : "11",
  });
  const { grantId } = saved.receipt as { grantId: string };
  const key = {
    customerId: "22",
    grantId,
    actionId: "54",
    eventId: crypto.randomUUID(),
  };
  const event = {
    ...key,
    occurredAt: Date.now() - 60_000,
    currency: "USD",
    value: 0,
    gclid: "private-click",
    adUserData: "granted",
    adPersonalization: "denied",
  };
  send.mockClear();
  function queue(...pages: unknown[]) {
    for (const page of pages) {
      send.mockResolvedValueOnce(Response.json(page));
    }
  }
  return { key, event, send, queue, route };
}

it("requires explicit measurement access and affirmative conversion consent", async () => {
  const { event, send } = await measurementAccount(false);
  expect((await call(validateEvent, event)).status).toBe(403);
  expect(send).not.toHaveBeenCalled();
});
it("validates a specific conversion and recovers delivery by event ID without repeating a write", async () => {
  const { key, event, send, queue } = await measurementAccount();
  for (const change of [
    { adUserData: "denied" },
    { adUserData: undefined },
    { adPersonalization: undefined },
    { value: -1 },
    { gclid: "" },
    { email: "private-extra" },
  ]) {
    const result = await call(validateEvent, { ...event, ...change });
    expect(result.status).toBe(400);
    expect(await result.text()).not.toContain("private-");
  }
  expect((await call(validateEvent, event, "stranger")).status).toBe(403);
  expect(
    (await call(validateEvent, { ...event, currency: "EUR" })).status
  ).toBe(422);
  expect(
    (await call(validateEvent, { ...event, occurredAt: Date.now() + 60_000 }))
      .status
  ).toBe(422);
  expect(send).not.toHaveBeenCalled();
  queue(...verify, actionPage, {});
  const validation = await ok(validateEvent, event);
  expect(validation).toMatchObject({
    phase: "validated",
    eventId: key.eventId,
  });
  const [url, init] = send.mock.calls.at(-1)!;
  expect(String(url)).toBe(
    "https://datamanager.googleapis.com/v1/events:ingest"
  );
  expect(init?.headers).not.toHaveProperty("developer-token");
  const body = JSON.parse(String(init?.body));
  expect(body).toMatchObject({
    validateOnly: true,
    destinations: [
      {
        operatingAccount: { accountId: "22" },
        loginAccount: { accountId: "11" },
        productDestinationId: "54",
      },
    ],
    events: [
      {
        transactionId: key.eventId,
        conversionValue: 0,
        currency: "USD",
        adIdentifiers: { gclid: event.gclid },
        consent: {
          adUserData: "CONSENT_GRANTED",
          adPersonalization: "CONSENT_DENIED",
        },
      },
    ],
  });
  const submission = { ...event, action: "SUBMIT_CONVERSION" };
  expect((await call(submitEvent, event)).status).toBe(400);
  expect((await call(submitEvent, { ...submission, value: 10 })).status).toBe(
    409
  );
  expect(send).toHaveBeenCalledTimes(6);
  queue(...verify, actionPage, { requestId: "receipt-1" });
  expect(await ok(submitEvent, submission)).toMatchObject({
    phase: "accepted",
    eventId: key.eventId,
  });
  expect(JSON.parse(String(send.mock.calls.at(-1)?.[1]?.body))).toEqual({
    ...body,
    validateOnly: false,
  });
  expect(await ok(submitEvent, submission)).toMatchObject({
    phase: "accepted",
  });
  expect(send).toHaveBeenCalledTimes(12);
  queue({
    requestStatusPerDestination: [
      {
        destination: body.destinations[0],
        requestStatus: "SUCCESS",
        warningInfo: {},
      },
    ],
  });
  expect(await ok(eventStatus, key)).toMatchObject({
    phase: "succeeded",
    warnings: true,
  });
  expect(
    new URL(String(send.mock.calls.at(-1)?.[0])).searchParams.get("requestId")
  ).toBe("receipt-1");
  expect(await ok(eventStatus, key)).toMatchObject({ phase: "succeeded" });
  expect(send).toHaveBeenCalledTimes(13);
  await ok("disconnect", { customerId: key.customerId, grantId: key.grantId });
  expect((await call(eventStatus, key)).status).toBe(403);
});
it("refuses foreign conversion actions and holds a lost acknowledgement for reconciliation", async () => {
  const { key, event, send, queue } = await measurementAccount();
  for (const patch of [
    { ownerCustomer: "customers/11" },
    { type: "WEBPAGE" },
    { status: "REMOVED" },
  ]) {
    queue(...verify, {
      results: [{ conversionAction: { ...conversionAction, ...patch } }],
    });
    expect((await call(validateEvent, event)).status).toBe(403);
  }
  queue(...verify, actionPage, {}, ...verify, actionPage);
  await ok(validateEvent, event);
  send.mockRejectedValueOnce(new Error("lost response"));
  const submission = { ...event, action: "SUBMIT_CONVERSION" };
  expect(await ok(submitEvent, submission)).toMatchObject({
    phase: "uncertain",
  });
  const count = send.mock.calls.length;
  expect(await ok(eventStatus, key)).toMatchObject({ phase: "uncertain" });
  expect(await ok(submitEvent, submission)).toMatchObject({
    phase: "uncertain",
  });
  expect(send).toHaveBeenCalledTimes(count);
});

it("rejects error envelopes, validates again after a definitive rejection and never races two submissions", async () => {
  const { event, key, queue, send } = await measurementAccount();
  const submission = { ...event, action: "SUBMIT_CONVERSION" };
  queue(...verify, actionPage, { error: { message: "private-validation" } });
  expect((await call(validateEvent, event)).status).toBe(422);
  expect((await call(submitEvent, submission)).status).toBe(409);
  queue(...verify, actionPage, {}, ...verify, actionPage);
  await ok(validateEvent, event);
  send.mockResolvedValueOnce(
    Response.json({ error: "private-rejection" }, { status: 400 })
  );
  expect(await ok(submitEvent, submission)).toMatchObject({
    phase: "rejected",
  });
  expect((await call(submitEvent, submission)).status).toBe(409);
  queue(...verify, actionPage, {}, ...verify, actionPage);
  await ok(validateEvent, event);
  const sent = signal();
  const release = signal();
  send.mockImplementationOnce(async () => {
    sent.resolve();
    await release.promise;
    return Response.json({ requestId: "receipt-2" });
  });
  const first = ok(submitEvent, submission);
  await sent.promise;
  const count = send.mock.calls.length;
  try {
    expect(await ok(submitEvent, submission)).toMatchObject({
      phase: "sending",
    });
    expect(send).toHaveBeenCalledTimes(count);
  } finally {
    release.resolve();
  }
  expect(await first).toMatchObject({ phase: "accepted" });
  const destination = JSON.parse(String(send.mock.calls.at(-1)?.[1]?.body))
    .destinations[0];
  const status = { destination, requestStatus: "PROCESSING" };
  queue(
    {
      requestStatusPerDestination: [
        {
          ...status,
          destination: { ...destination, productDestinationId: "99" },
        },
      ],
    },
    { requestStatusPerDestination: [status] },
    {
      requestStatusPerDestination: [
        {
          ...status,
          requestStatus: "FAILED",
          errorInfo: {
            errorCounts: [
              {
                reason: "PROCESSING_ERROR_REASON_INVALID_GCLID",
                recordCount: "1",
              },
              { reason: "private-provider-message" },
            ],
          },
        },
      ],
    }
  );
  expect((await call(eventStatus, key)).status).toBe(422);
  expect(await ok(eventStatus, key)).toMatchObject({ phase: "processing" });
  for (let i = 0; i < 2; i++) {
    expect(await ok(eventStatus, key)).toMatchObject({
      phase: "failed",
      attempts: 2,
      errors: ["invalid_click", "other"],
    });
  }
  expect(send).toHaveBeenCalledTimes(count + 3);
});

it("expires a validation and stops when the grant disappears during action lookup", async () => {
  const { key, event, send, queue } = await measurementAccount();
  queue(...verify, actionPage, {});
  await ok(validateEvent, event);
  await Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE google_ad_conversions SET validated_at=clock_timestamp()-interval '11 minutes' WHERE workspace_id=${workspaceId} AND event_id=${key.eventId}`;
    }).pipe(Effect.provide(pg))
  );
  expect(await ok(eventStatus, key)).toMatchObject({ phase: "expired" });
  expect(
    (await call(submitEvent, { ...event, action: "SUBMIT_CONVERSION" })).status
  ).toBe(409);
  queue(...verify, actionPage, {}, ...verify);
  await ok(validateEvent, event);
  send.mockImplementationOnce(async () => {
    await ok("disconnect", {
      customerId: key.customerId,
      grantId: key.grantId,
    });
    return Response.json(actionPage);
  });
  expect(
    (await call(submitEvent, { ...event, action: "SUBMIT_CONVERSION" })).status
  ).toBe(403);
  expect(
    send.mock.calls.filter(([url]) => String(url).endsWith("events:ingest"))
  ).toHaveLength(2);
});

it("pages conversion history without click identifiers or access to other actions", async () => {
  const { event, key, queue, send } = await measurementAccount();
  const operation = "conversions/history";
  const query = {
    customerId: key.customerId,
    grantId: key.grantId,
    actionId: key.actionId,
    limit: 1,
  };
  expect(await ok(operation, query)).toEqual({ events: [], nextCursor: null });
  expect((await call(operation, { ...query, limit: 26 })).status).toBe(400);
  const second = { ...event, eventId: crypto.randomUUID() };
  queue(...verify, actionPage, {}, ...verify, actionPage, {});
  await ok(validateEvent, event);
  await ok(validateEvent, second);
  const count = send.mock.calls.length;
  const first = await ok(operation, query);
  expect(first).toMatchObject({
    events: [{ eventId: second.eventId, phase: "validated", attempts: 0 }],
    nextCursor: expect.any(String),
  });
  const next = { ...query, cursor: first.nextCursor };
  expect((await call(operation, { ...next, actionId: "55" })).status).toBe(422);
  expect((await call(operation, next, "stranger")).status).toBe(403);
  expect(await ok(operation, next)).toMatchObject({
    events: [{ eventId: key.eventId }],
    nextCursor: null,
  });
  expect(send).toHaveBeenCalledTimes(count);
});

it("keeps direct measurement permission through refresh and records no click ID in the delivery ledger", async () => {
  const { event, key, queue, send, route } = await measurementAccount(
    true,
    true
  );
  queue(
    { ...tokens, scope: undefined, access_token: "private-rotated" },
    ...route,
    actionPage,
    {},
    ...route,
    actionPage,
    { requestId: "direct-receipt" }
  );
  await ok(validateEvent, event);
  const submission = { ...event, action: "SUBMIT_CONVERSION" };
  expect(await ok(submitEvent, submission)).toMatchObject({
    phase: "accepted",
    attempts: 1,
  });
  const [, init] = send.mock.calls.at(-1)!;
  expect(init?.headers).toHaveProperty(
    "authorization",
    "Bearer private-rotated"
  );
  const body = JSON.parse(String(init?.body));
  expect(body.destinations[0]).toMatchObject({
    loginAccount: { accountId: "22" },
    operatingAccount: { accountId: "22" },
  });
  const stored = await Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* sql`SELECT to_jsonb(c) AS record FROM google_ad_conversions c WHERE workspace_id=${workspaceId} AND event_id=${key.eventId}`;
    }).pipe(Effect.provide(pg))
  );
  expect(stored).toHaveLength(1);
  expect(JSON.stringify(stored)).not.toContain("private-");
});
