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
