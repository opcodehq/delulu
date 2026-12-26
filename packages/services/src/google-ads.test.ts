import { Effect, Redacted } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import {
  directGoogleAdsCustomers,
  managedGoogleAdsCustomers,
  verifyGoogleAdsCustomer,
} from "./google-ads";
import {
  googleAdsAssets,
  googleAdsCampaigns,
  googleAdsDeliverySettings,
  googleAdsReport,
  googleConversionActions,
} from "./google-ads-reports";

const privateData = /private-provider-body|test-access|test-developer/;
const run = Effect.runPromise;
const credentials = {
  accessToken: Redacted.make("test-access"),
};
const direct = { customerId: "22", loginCustomerId: null };
const managed = { customerId: "22", loginCustomerId: "11" };
const roots = {
  resourceNames: ["customers/11", "customers/22", "customers/11"],
};
const account = {
  id: "22",
  currencyCode: "USD",
  timeZone: "America/New_York",
  testAccount: false,
  manager: false,
  status: "ENABLED",
};
const child = { ...account, clientCustomer: "customers/22", level: "2" };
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
const hierarchy = { results: [{ customerClient: child }] };
const range = { since: "2024-02-29", until: "2024-03-12" };
const metrics = {
  costMicros: "900719925474099301",
  clicks: "0",
  conversions: 1.25,
  conversionsValue: 13.875,
};
const campaign = { id: "55" };
const adGroup = { id: "66" };
const adGroupAd = { ad: { id: "77", type: "VIDEO_AD" } };
function fixture(...responses: unknown[]) {
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("unexpected provider call"));
  for (const response of responses) {
    fetch.mockResolvedValueOnce(
      response instanceof Response ? response : Response.json(response)
    );
  }
  return fetch;
}
afterEach(() => {
  vi.restoreAllMocks();
});

it("lists only unique accessible roots without a login customer", async () => {
  const fetch = fixture(roots);
  expect(await run(directGoogleAdsCustomers(credentials))).toEqual([
    "11",
    "22",
  ]);
  expect(String(fetch.mock.calls[0]?.[0])).toBe(
    "https://googleads.googleapis.com/v26/customers:listAccessibleCustomers"
  );
  expect(fetch.mock.calls[0]?.[1]).toMatchObject({
    method: "GET",
    redirect: "manual",
    headers: {
      authorization: "Bearer test-access",
    },
  });
  expect(fetch.mock.calls[0]?.[1]?.headers).not.toHaveProperty(
    "login-customer-id"
  );
  // Google ignores developer tokens and plans to reject them.
  expect(fetch.mock.calls[0]?.[1]?.headers).not.toHaveProperty(
    "developer-token"
  );
});
it("paginates indirect clients with stable queries", async () => {
  const fetch = fixture(
    roots,
    manager,
    { ...hierarchy, nextPageToken: "next" },
    roots,
    manager,
    {}
  );
  const first = await run(managedGoogleAdsCustomers(credentials, "11"));
  expect(first.accounts).toMatchObject([{ ...managed, level: "2" }]);
  expect(
    (
      await run(
        managedGoogleAdsCustomers(
          credentials,
          "11",
          first.nextPageToken ?? undefined
        )
      )
    ).accounts
  ).toEqual([]);
  const body = (index: number) =>
    JSON.parse(String(fetch.mock.calls[index]?.[1]?.body));
  expect(body(5)).toEqual({ ...body(2), pageToken: "next" });
  expect(body(5)).not.toHaveProperty("pageSize");
});
it.each([
  {},
  { results: [{ customerClient: { ...child, status: "SUSPENDED" } }] },
])("never falls back to direct access after loss of manager access", async (page) => {
  const fetch = fixture(roots, manager, page);
  expect(
    (await run(Effect.flip(verifyGoogleAdsCustomer(credentials, managed))))
      .reason
  ).toBe("denied");
  expect(fetch).toHaveBeenCalledTimes(3);
});
it.each([
  { id: "11", clientCustomer: "customers/11" },
  { clientCustomer: "customers/44" },
  { testAccount: true },
  { level: "0" },
])("rejects inconsistent hierarchy data %j", async (patch) => {
  fixture(roots, manager, {
    results: [{ customerClient: { ...child, ...patch } }],
  });
  expect(
    (await run(Effect.flip(managedGoogleAdsCustomers(credentials, "11"))))
      .reason
  ).toBe("invalid");
});
it("stops before querying a root that is no longer accessible", async () => {
  const fetch = fixture({});
  expect(
    (await run(Effect.flip(verifyGoogleAdsCustomer(credentials, direct))))
      .reason
  ).toBe("denied");
  expect(fetch).toHaveBeenCalledTimes(1);
});
it.each([
  401, 403, 429, 503,
])("sanitizes provider errors %i", async (status) => {
  fixture(Response.json({ message: "private-provider-body" }, { status }));
  const error = await run(Effect.flip(directGoogleAdsCustomers(credentials)));
  expect(error.reason).toBe(
    status === 401 || status === 403 ? "denied" : "unavailable"
  );
  expect(JSON.stringify(error)).not.toMatch(privateData);
});
it.each([
  ["account", "customer", {}],
  ["campaign", "campaign", { campaign }],
  ["adGroup", "ad_group", { campaign, adGroup }],
  ["ad", "ad_group_ad", { campaign, adGroup, adGroupAd }],
] as const)("reports %s spend under the selected manager without rounding", async (level, table, details) => {
  const fetch = fixture(roots, manager, hierarchy, profile, {
    results: [{ customer, ...details, metrics }],
  });
  const report = await run(
    googleAdsReport(credentials, managed, { ...range, level })
  );
  expect(report.rows).toMatchObject([
    {
      spend: "900719925474.099301",
      costMicros: metrics.costMicros,
      conversions: 1.25,
      conversionsValue: 13.875,
      clicks: "0",
      impressions: null,
    },
  ]);
  expect(report.account).toMatchObject(managed);
  expect(fetch.mock.calls).toHaveLength(5);
  for (const [url, init] of fetch.mock.calls.slice(3)) {
    expect(String(url)).toContain("/customers/22/googleAds:search");
    expect(init?.headers).toHaveProperty("login-customer-id", "11");
  }
  expect(String(fetch.mock.calls[2]?.[1]?.body)).toContain(
    "customer_client.id = 22"
  );
  expect(String(fetch.mock.calls[4]?.[1]?.body)).toContain(
    "metrics.conversions, metrics.conversions_value"
  );
  expect(String(fetch.mock.calls[4]?.[1]?.body)).toContain(
    " FROM " +
      table +
      " WHERE segments.date BETWEEN '2024-02-29' AND '2024-03-12'"
  );
});
it.each([
  { since: "2023-02-29" },
  { until: "2024-01-01" },
  { since: "2024-02-29' OR 1=1" },
  { pageToken: "bad token" },
])("rejects malformed report inputs before fetching %j", async (patch) => {
  const fetch = fixture();
  expect(
    (
      await run(
        Effect.flip(
          googleAdsReport(credentials, direct, {
            ...range,
            level: "account",
            ...patch,
          })
        )
      )
    ).reason
  ).toBe("invalid");
  expect(fetch).not.toHaveBeenCalled();
});
it("rejects nonnumeric manager and customer IDs before fetching", async () => {
  const fetch = fixture();
  for (const route of [
    { ...managed, loginCustomerId: "../42" },
    { ...managed, customerId: "22 OR 1=1" },
  ]) {
    expect(
      (await run(Effect.flip(verifyGoogleAdsCustomer(credentials, route))))
        .reason
    ).toBe("invalid");
  }
  expect(fetch).not.toHaveBeenCalled();
});
it.each([
  { customer: { ...customer, id: "88" } },
  { customer: { ...customer, currencyCode: "EUR" } },
  { segments: { date: range.since } },
  { metrics: { clicks: 0 } },
  { metrics: { conversions: "oops" } },
  { metrics: { conversionsValue: "Infinity" } },
  { metrics: { costMicros: "1.0" } },
  { campaign },
])("rejects invalid account report data %j", async (patch) => {
  fixture(roots, profile, { results: [{ customer, ...patch }] });
  expect(
    (
      await run(
        Effect.flip(
          googleAdsReport(credentials, direct, { ...range, level: "account" })
        )
      )
    ).reason
  ).toBe("invalid");
});
it("distinguishes unavailable spend from zero on direct accounts", async () => {
  fixture(roots, profile, {
    results: [
      { customer, campaign },
      {
        customer,
        campaign: { id: "12" },
        metrics: { costMicros: "0", conversions: 0, conversionsValue: 0 },
      },
    ],
  });
  const result = await run(
    googleAdsReport(credentials, direct, { ...range, level: "campaign" })
  );
  expect(result.rows).toMatchObject([
    { conversions: null, conversionsValue: null },
    { conversions: 0, conversionsValue: 0 },
  ]);
  expect(result.rows.map((row) => row.spend)).toEqual([null, "0.000000"]);
});
it("rejects duplicate rows and repeated cursors", async () => {
  const row = { customer, campaign };
  fixture(roots, profile, { results: [row, row] }, roots, profile, {
    nextPageToken: "repeat",
  });
  for (const pageToken of ["initial", "repeat"]) {
    expect(
      (
        await run(
          Effect.flip(
            googleAdsReport(credentials, direct, {
              ...range,
              level: "campaign",
              pageToken,
            })
          )
        )
      ).reason
    ).toBe("invalid");
  }
});
it("scopes asset identity to the selected account and keeps spend separate", async () => {
  const asset = {
    id: "42",
    type: "IMAGE",
    resourceName: "customers/22/assets/42",
  };
  fixture(roots, profile, { results: [{ asset }] }, roots, profile, {
    results: [{ asset: { ...asset, resourceName: "customers/11/assets/42" } }],
  });
  expect((await run(googleAdsAssets(credentials, direct))).assets).toEqual([
    { id: "42", name: null, type: "IMAGE" },
  ]);
  expect(
    (await run(Effect.flip(googleAdsAssets(credentials, direct)))).reason
  ).toBe("invalid");
});

const settings = {
  id: "42",
  resourceName: "customers/22/campaigns/42",
  status: "ENABLED",
  advertisingChannelType: "SEARCH",
};
const linkedBudget = "customers/22/campaignBudgets/53";
it("keeps shared Google budgets distinct from spend, preserves zero and paginates by campaign", async () => {
  const campaignBudget = {
    resourceName: linkedBudget,
    period: "CUSTOM_PERIOD",
    totalAmountMicros: "0",
    explicitlyShared: false,
  };
  const rows = [
    { campaign: { ...settings, campaignBudget: linkedBudget }, campaignBudget },
    {
      campaign: {
        ...settings,
        id: "43",
        resourceName: "customers/22/campaigns/43",
      },
    },
  ];
  const send = fixture(
    roots,
    profile,
    { results: rows, nextPageToken: "next" },
    roots,
    profile,
    {}
  );
  const first = await run(googleAdsCampaigns(credentials, direct));
  expect(first.campaigns).toMatchObject([
    {
      id: "42",
      budget: {
        id: "53",
        amountMicros: null,
        totalAmountMicros: "0",
        shared: false,
      },
    },
    { id: "43", budget: null },
  ]);
  expect(
    await run(googleAdsCampaigns(credentials, direct, first.nextPageToken!))
  ).toMatchObject({ campaigns: [], nextPageToken: null });
  const body = JSON.parse(String(send.mock.calls[5]?.[1]?.body));
  expect(body.pageToken).toBe("next");
  expect(body.query).toContain("FROM campaign ORDER BY campaign.id");
  expect(body.query).not.toContain("metrics.");
});
it.each([
  { results: [{ campaign: settings }, { campaign: settings }] },
  {
    results: [
      { campaign: { ...settings, resourceName: "customers/11/campaigns/42" } },
    ],
  },
  {
    results: [
      {
        campaign: { ...settings, campaignBudget: linkedBudget },
        campaignBudget: { resourceName: linkedBudget + "1" },
      },
    ],
  },
  {
    results: [
      {
        campaign: {
          ...settings,
          campaignBudget: "customers/11/campaignBudgets/53",
        },
        campaignBudget: { resourceName: "customers/11/campaignBudgets/53" },
      },
    ],
  },
  { nextPageToken: "repeat" },
])("rejects inconsistent campaign inventory %j", async (response) => {
  fixture(roots, profile, response);
  expect(
    await run(Effect.flip(googleAdsCampaigns(credentials, direct, "repeat")))
  ).toMatchObject({ reason: "invalid" });
});

function placement(groupId: string, adId: string) {
  const campaign = {
    id: "13",
    status: "PAUSED",
    resourceName: "customers/22/campaigns/13",
  };
  const adGroup = {
    id: groupId,
    resourceName: "customers/22/adGroups/" + groupId,
    status: "ENABLED",
    type: "SEARCH_STANDARD",
    campaign: campaign.resourceName,
  };
  return {
    campaign,
    adGroup,
    adGroupAd: {
      adGroup: adGroup.resourceName,
      resourceName: "customers/22/adGroupAds/" + groupId + "~" + adId,
      status: "ENABLED",
      ad: { id: adId, type: "RESPONSIVE_SEARCH_AD" },
    },
  };
}
const assignment = placement("44", "55");
it("allows one Google ad in separate groups and preserves missing review data", async () => {
  const send = fixture(roots, profile, {
    results: [assignment, placement("45", "55")],
  });
  const result = await run(
    googleAdsDeliverySettings(credentials, direct, "ads")
  );
  expect(result.items).toMatchObject([
    {
      groupId: "44",
      cpcBidMicros: null,
      ad: { id: "55", approvalStatus: null, reviewStatus: null },
    },
    { groupId: "45", ad: { id: "55" } },
  ]);
  const query = JSON.parse(String(send.mock.calls[2]?.[1]?.body)).query;
  expect(query).toContain(
    "FROM ad_group_ad ORDER BY ad_group.id, ad_group_ad.ad.id"
  );
  expect(query).not.toContain("metrics.");
});
it.each([
  { results: [assignment, assignment] },
  {
    results: [
      {
        ...assignment,
        campaign: {
          ...assignment.campaign,
          resourceName: "customers/99/campaigns/13",
        },
      },
    ],
  },
  {
    results: [
      {
        ...assignment,
        adGroup: {
          ...assignment.adGroup,
          campaign: "customers/22/campaigns/14",
        },
      },
    ],
  },
  { results: [{ ...assignment, adGroupAd: placement("45", "55").adGroupAd }] },
  {
    results: [
      {
        ...assignment,
        adGroupAd: {
          ...assignment.adGroupAd,
          resourceName: "customers/99/adGroupAds/44~55",
        },
      },
    ],
  },
  { results: [{ ...assignment, adGroupAd: undefined }] },
  { nextPageToken: "repeat" },
])("rejects invalid Google ad assignments %j", async (page) => {
  fixture(roots, profile, page);
  expect(
    await run(
      Effect.flip(
        googleAdsDeliverySettings(credentials, direct, "ads", "repeat")
      )
    )
  ).toMatchObject({ reason: "invalid" });
});

it.each([
  ["account", {}],
  ["campaign", { campaign }],
  ["adGroup", { campaign, adGroup }],
  ["ad", { campaign, adGroup, adGroupAd }],
] as const)("groups %s metrics by sparse account-local days", async (level, details) => {
  const fetch = fixture(roots, profile, {
    results: [
      { customer, ...details, segments: { date: range.since }, metrics },
      {
        customer,
        ...details,
        segments: { date: range.until },
        metrics: { costMicros: "0" },
      },
    ],
  });
  const result = await run(
    googleAdsReport(credentials, direct, { ...range, level, breakdown: "day" })
  );
  expect(result).toMatchObject({
    breakdown: "day",
    rows: [
      { date: range.since, spend: "900719925474.099301", conversions: 1.25 },
      { date: range.until, spend: "0.000000", conversions: null },
    ],
  });
  expect(String(fetch.mock.calls.at(-1)?.[1]?.body)).toContain(
    "segments.date, metrics.cost_micros"
  );
});

it.each([
  { dates: [undefined] },
  { dates: ["2024-02-30"] },
  { dates: ["2024-02-28"] },
  { dates: ["2024-03-13"] },
  { dates: [range.until, range.until] },
])("rejects malformed daily groups %j", async ({ dates }) => {
  fixture(roots, profile, {
    results: dates.map((date) => ({
      customer,
      ...(date ? { segments: { date } } : {}),
    })),
  });
  const failure = await run(
    Effect.flip(
      googleAdsReport(credentials, direct, {
        ...range,
        level: "account",
        breakdown: "day",
      })
    )
  );
  expect(failure.reason).toBe("invalid");
});

const action = {
  id: "54",
  resourceName: "customers/22/conversionActions/54",
  category: "PURCHASE",
  type: "WEBPAGE",
  status: "ENABLED",
};
it("keeps system and shared conversion ownership separate from the selected customer", async () => {
  const fetch = fixture(
    roots,
    manager,
    hierarchy,
    profile,
    {
      results: [
        { conversionAction: action },
        {
          conversionAction: {
            ...action,
            id: "55",
            resourceName: "customers/22/conversionActions/55",
            ownerCustomer: "customers/11",
            viewThroughLookbackWindowDays: "0",
          },
        },
      ],
      nextPageToken: "page-two",
    },
    roots,
    manager,
    hierarchy,
    profile,
    {}
  );
  const result = await run(googleConversionActions(credentials, managed));
  expect(result).toMatchObject({
    account: managed,
    conversionActions: [
      { id: "54", ownerCustomerId: null, primaryForGoal: null },
      { id: "55", ownerCustomerId: "11", viewThroughLookbackWindowDays: "0" },
    ],
  });
  expect(
    await run(
      googleConversionActions(credentials, managed, result.nextPageToken!)
    )
  ).toMatchObject({ conversionActions: [], nextPageToken: null });
  const [url, options] = fetch.mock.calls.at(-1)!;
  expect(String(url)).toContain("/customers/22/googleAds:search");
  expect(options?.headers).toHaveProperty("login-customer-id", "11");
  const request = JSON.parse(String(options?.body));
  expect(request.pageToken).toBe("page-two");
  expect(request.query).toContain("FROM conversion_action");
  expect(request.query).not.toContain("tag_snippets");
});
it.each(
  [
    [{ ...action, resourceName: "customers/11/conversionActions/54" }],
    [{ ...action, ownerCustomer: "customers/11/other" }],
    [{ ...action, clickThroughLookbackWindowDays: "-1" }],
    [action, action],
  ].map((actions) => ({ actions }))
)("rejects ambiguous conversion metadata %j", async ({ actions }) => {
  fixture(roots, profile, {
    results: actions.map((conversionAction) => ({ conversionAction })),
  });
  expect(
    (await run(Effect.flip(googleConversionActions(credentials, direct))))
      .reason
  ).toBe("invalid");
});
