import { Effect } from "effect";
import { expect, it } from "vitest";
import { parseSearchDraft, searchCampaignPlan } from "./google-ads-campaign";

const draft = {
  customerId: "22",
  grantId: "20d27158-b8d6-46da-9191-3d0bf7a4d1aa",
  name: "Opening week",
  currency: "USD",
  totalBudgetMicros: "9007199254740993",
  start: "2096-02-28",
  end: "2096-03-01",
  locationIds: ["2840", "2124"],
  languageIds: ["1000"],
  politicalAdvertising: "DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING" as const,
};
const account = {
  loginCustomerId: "11",
  timeZone: "America/New_York",
  testAccount: true,
  currency: "USD",
};
const run = Effect.runPromise;
it.each([
  { totalBudgetMicros: "9223372036854775808" },
  { totalBudgetMicros: "0" },
  { totalBudgetMicros: "1.3" },
  { totalBudgetMicros: "12e6" },
  { locationIds: [] },
  { languageIds: [] },
  { locationIds: ["22", "22"] },
  { languageIds: ["1000/1"] },
  { locationIds: ["9223372036854775808"] },
  { name: "\nTest" },
  { name: "Bad\u0000Name" },
  { start: "2095-02-29" },
  { end: "2096-02-29" },
  { end: "2096-06-01" },
  { end: "2095-01-01" },
  { politicalAdvertising: undefined },
  { validateOnly: false },
  { partialFailure: true },
  { status: "ENABLED" },
  { loginCustomerId: "77" },
])("rejects invalid campaign terms %j", async (patch) => {
  const error = await run(
    Effect.flip(parseSearchDraft({ ...draft, ...patch } as typeof draft))
  );
  expect(error.reason).toBe("invalid");
});
it("binds the preview revision to the normalized operations and grant", async () => {
  const parsed = await run(parseSearchDraft(draft));
  const plan = await run(searchCampaignPlan(parsed, account, "grant-A"));
  const reordered = await run(
    parseSearchDraft({ ...draft, locationIds: ["2124", "2840"] })
  );
  expect(await run(searchCampaignPlan(reordered, account, "grant-A"))).toEqual(
    plan
  );
  expect(plan.operations[0]).toEqual({
    campaignBudgetOperation: {
      create: {
        resourceName: "customers/22/campaignBudgets/-1",
        period: "CUSTOM_PERIOD",
        totalAmountMicros: draft.totalBudgetMicros,
        explicitlyShared: false,
        deliveryMethod: "STANDARD",
      },
    },
  });
  expect(plan.operations[1]).toMatchObject({
    campaignOperation: {
      create: {
        status: "PAUSED",
        campaignBudget: "customers/22/campaignBudgets/-1",
        startDateTime: "2096-02-28 00:00:00",
        endDateTime: "2096-03-01 23:59:59",
        containsEuPoliticalAdvertising: draft.politicalAdvertising,
        networkSettings: {
          targetSearchNetwork: false,
          targetGoogleSearch: true,
          targetContentNetwork: false,
        },
        geoTargetTypeSetting: { positiveGeoTargetType: "PRESENCE" },
      },
    },
  });
  expect(plan.operations).toHaveLength(5);
  for (const patch of [
    { totalBudgetMicros: "9007199254740994" },
    { name: "Closing week" },
    { end: "2096-03-02" },
    { locationIds: ["2840"] },
    { languageIds: ["1001"] },
  ]) {
    const changed = await run(
      searchCampaignPlan({ ...parsed, ...patch }, account, "grant-A")
    );
    expect(changed.preview.revision).not.toBe(plan.preview.revision);
  }
  expect(
    (await run(searchCampaignPlan(parsed, account, "grant-B"))).preview.revision
  ).not.toBe(plan.preview.revision);
});
it("refuses currency drift, stale dates and unknown time zones", async () => {
  const parsed = await run(parseSearchDraft(draft));
  for (const mismatch of [{ currency: "EUR" }, { timeZone: "Unknown/Zone" }]) {
    expect(
      (
        await run(
          Effect.flip(
            searchCampaignPlan(parsed, { ...account, ...mismatch }, "grant")
          )
        )
      ).reason
    ).toBe("invalid");
  }
  expect(
    (
      await run(
        Effect.flip(
          searchCampaignPlan(
            { ...parsed, start: "2000-01-01", end: "2000-01-03" },
            account,
            "grant"
          )
        )
      )
    ).reason
  ).toBe("invalid");
});

const adGroup = {
  name: "Summer trips",
  cpcBidMicros: "1200001",
  keywords: [
    { text: "lake trips", matchType: "PHRASE" },
    { text: "quick getaways", matchType: "EXACT" },
  ],
  finalUrl: "https://example.com/trips",
  headlines: ["Book a Trip", "Weekend Tours", "Discover the Lake"],
  descriptions: ["Plan your next trip.", "Explore new destinations."],
};
it.each([
  { name: " " },
  { cpcBidMicros: "0" },
  { cpcBidMicros: "9007199254740994" },
  { cpcBidMicros: "1.25" },
  { keywords: [] },
  { keywords: [{ text: "test", matchType: "DYNAMIC" }] },
  {
    keywords: [
      {
        text: "one two three four five six seven eight nine ten eleven",
        matchType: "BROAD",
      },
    ],
  },
  {
    keywords: [
      adGroup.keywords[0],
      { text: "LAKE TRIPS", matchType: "PHRASE" },
    ],
  },
  { headlines: ["Only one"] },
  { headlines: ["One", "Two", "one"] },
  { headlines: ["First", "Second", "x".repeat(31)] },
  { descriptions: ["One"] },
  { descriptions: ["First", "x".repeat(91)] },
  { finalUrl: "javascript:alert(1)" },
  { finalUrl: "https://user:pw@example.com" },
  { finalUrl: "http://example.com" },
  { status: "ENABLED" },
  { trackingUrlTemplate: "https://other.example.com" },
])("rejects invalid Search ad input %j", async (patch) => {
  const error = await run(
    Effect.flip(
      parseSearchDraft({ ...draft, adGroup: { ...adGroup, ...patch } })
    )
  );
  expect(error.reason).toBe("invalid");
});
it("binds every keyword, bid and responsive ad to the paused campaign revision", async () => {
  const planFor = async (group: typeof adGroup) =>
    run(
      searchCampaignPlan(
        await run(parseSearchDraft({ ...draft, adGroup: group })),
        account,
        "grant-A"
      )
    );
  const original = await planFor(adGroup);
  const parent = "customers/22/adGroups/-3";
  expect(original.operations.slice(-4)).toEqual([
    {
      adGroupOperation: {
        create: {
          resourceName: parent,
          campaign: "customers/22/campaigns/-2",
          name: adGroup.name,
          status: "ENABLED",
          type: "SEARCH_STANDARD",
          cpcBidMicros: "1200001",
        },
      },
    },
    ...[...adGroup.keywords].reverse().map((keyword) => ({
      adGroupCriterionOperation: {
        create: { adGroup: parent, status: "ENABLED", keyword },
      },
    })),
    {
      adGroupAdOperation: {
        create: {
          adGroup: parent,
          status: "ENABLED",
          ad: {
            finalUrls: [adGroup.finalUrl],
            responsiveSearchAd: {
              headlines: adGroup.headlines.map((text) => ({ text })),
              descriptions: adGroup.descriptions.map((text) => ({ text })),
            },
          },
        },
      },
    },
  ]);
  expect(
    await planFor({ ...adGroup, keywords: [...adGroup.keywords].reverse() })
  ).toEqual(original);
  for (const patch of [
    { cpcBidMicros: "1200002" },
    { finalUrl: "https://example.com/other" },
    { keywords: [{ text: "other", matchType: "BROAD" }] },
    { headlines: ["A", "B", "C"] },
    { descriptions: ["Now", "Later"] },
  ]) {
    const changed = await planFor({ ...adGroup, ...patch });
    expect(changed.prefix).not.toBe(original.prefix);
    expect(changed.preview.revision).not.toBe(original.preview.revision);
  }
});
