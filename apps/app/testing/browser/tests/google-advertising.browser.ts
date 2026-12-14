import { expect, type Page, type Route, test } from "@playwright/test";
import { fixtureOrigin } from "../fixture-origin";
import { downloadAdReport } from "./download-ad-report";
import { guardFixtureRequests } from "./fixture-guards";

guardFixtureRequests();
const callback = fixtureOrigin + "/__google-ads";
const api = fixtureOrigin + "/v1/workspaces/workspace_a/advertising/google/";
const state = "s".repeat(43);
const proof = "p".repeat(43);
const attemptId = "dcd56212-45d2-4e03-938a-44aef746bf48";
const grantId = "9a4c2473-5974-4aee-a333-c4224f9cee27";
const route = { customerId: "22", loginCustomerId: "11" };
const account = {
  ...route,
  name: "North Studio",
  currency: "USD",
  timeZone: "UTC",
  testAccount: true,
  status: "ENABLED",
  manager: false,
};
const manager = {
  ...account,
  customerId: "11",
  loginCustomerId: null,
  name: "Agency",
  manager: true,
};
const receipt = { ...route, grantId };

const mismatches = [
  { status: "SUSPENDED" },
  { loginCustomerId: null },
  { customerId: "888" },
  { currency: "CAD" },
  { testAccount: false },
  { timeZone: "Asia/Kolkata" },
];

async function setup(
  page: Page,
  mode:
    | "recover"
    | "direct"
    | "denied"
    | "badLink"
    | "wrongReceipt" = "recover",
  measurement = false
) {
  const calls: string[] = [];
  const target = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  target.search = new URLSearchParams({
    state,
    client_id: "test",
    scope:
      "https://www.googleapis.com/auth/adwords" +
      (measurement ? " https://www.googleapis.com/auth/datamanager" : ""),
    redirect_uri: callback,
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "false",
    response_type: "code",
    code_challenge_method: "S256",
    code_challenge: "v".repeat(43),
  }).toString();
  if (mode === "badLink") {
    target.searchParams.append("redirect_uri", "https://unexpected.test/");
  }
  await page.route("https://accounts.google.com/**", (request) =>
    request.fulfill({
      status: 302,
      headers: {
        location:
          callback +
          "?state=" +
          state +
          (mode === "denied" ? "&error=access_denied" : "&code=one-use"),
      },
    })
  );
  let saved = false;
  const overrides = [...mismatches];
  let continuation = 0;
  let wrongKind = true;
  await page.route(api + "*", async (request) => {
    const req = request.request();
    const op = req.url().slice(api.length);
    calls.push(op);
    expect(req.method()).toBe("POST");
    expect(req.headers().authorization).toBe("Bearer fixture");
    const body = req.postDataJSON();
    if (
      [
        "callback",
        "status",
        "roots",
        "inspect",
        "clients",
        "complete",
        "cancel",
      ].includes(op)
    ) {
      expect(body).toMatchObject({ attemptId, proof });
    }
    switch (op) {
      case "start":
        expect(body).toEqual(measurement ? { measurement: true } : {});
        return request.fulfill({
          json: {
            attemptId,
            proof,
            url: target.href,
            expiresAt: "2026-12-13T12:00:00Z",
          },
        });
      case "callback":
        expect(body).toEqual({ attemptId, proof, state, code: "one-use" });
        return mode === "recover"
          ? request.abort()
          : request.fulfill({ json: { phase: "selecting" } });
      case "cancel":
        return request.fulfill({ json: { phase: "cancelled" } });
      case "status":
        return request.fulfill({
          json: saved
            ? { phase: "completed", receipt }
            : { phase: "selecting" },
        });
      case "roots":
        return request.fulfill({ json: ["11", "22"] });
      case "inspect":
        return request.fulfill({
          json:
            body.rootId === "11"
              ? manager
              : { ...account, loginCustomerId: null },
        });
      case "clients":
        expect(body.rootId).toBe("11");
        return request.fulfill({
          json:
            body.cursor === "more"
              ? { accounts: [{ ...account, level: "2" }], nextCursor: null }
              : {
                  accounts: [
                    {
                      ...account,
                      level: "1",
                      customerId: "88",
                      status: "SUSPENDED",
                      name: "Disabled account",
                    },
                  ],
                  nextCursor: "more",
                },
        });
      case "complete": {
        const loginCustomerId = mode === "recover" ? "11" : null;
        expect(body).toEqual({
          attemptId,
          proof,
          customerId: "22",
          loginCustomerId,
        });
        saved = true;
        return mode === "recover"
          ? request.abort()
          : request.fulfill({
              json: {
                phase: "completed",
                receipt: {
                  ...receipt,
                  loginCustomerId:
                    mode === "wrongReceipt" ? "11" : loginCustomerId,
                },
              },
            });
      }
      case "linked":
        return request.fulfill({
          json: {
            accounts: saved
              ? [
                  {
                    ...account,
                    grantId,
                    refreshExpiresAt: null,
                    access: "connected",
                  },
                ]
              : [],
            nextCursor: null,
          },
        });
      case "conversion-actions":
        expect(body).toEqual({ customerId: "22", grantId });
        return request.fulfill({
          json: {
            account,
            fetchedAt: Date.now(),
            nextCursor: null,
            conversionActions: [
              {
                id: "54",
                ownerCustomerId: "22",
                name: "Order paid",
                type: "UPLOAD_CLICKS",
                category: "PURCHASE",
                status: "ENABLED",
                primaryForGoal: false,
                countingType: null,
                attributionModel: "GOOGLE_ADS_LAST_CLICK",
                clickThroughLookbackWindowDays: "30",
                viewThroughLookbackWindowDays: "0",
              },
            ],
          },
        });
      case "report":
        if ("breakdown" in body) {
          expect(body.breakdown).toBe("day");
        }
        expect(body).toMatchObject({
          customerId: "22",
          grantId,
          level: "adGroup",
        });
        expect(body).not.toHaveProperty("loginCustomerId");
        if (body.cursor) {
          expect(body.cursor).toBe("batch-two");
          continuation++;
        }
        return request.fulfill({
          json: {
            account: {
              ...account,
              ...overrides.shift(),
              ...(body.cursor && continuation === 3
                ? { loginCustomerId: "33" }
                : {}),
            },
            level: body.level,
            breakdown: body.breakdown,
            since: body.since,
            until: body.until,
            fetchedAt: Date.now(),
            nextCursor: body.cursor
              ? continuation <= 2
                ? "fresh-token"
                : null
              : "batch-two",
            rows: [
              {
                ...(body.breakdown === "day"
                  ? { date: body.cursor ? body.until : body.since }
                  : {}),
                campaignId: "1",
                campaignName: null,
                adGroupId:
                  !body.breakdown && body.cursor && continuation > 2
                    ? "3"
                    : "2",
                adGroupName:
                  !body.breakdown && body.cursor && continuation > 2
                    ? "Spring"
                    : "Autumn",
                adId: null,
                adName: null,
                adType: null,
                costMicros: "0",
                conversions: 1.25,
                conversionsValue: 0,
                spend: "0.000000",
                clicks: "0",
                impressions: null,
              },
            ],
          },
        });
      case "delivery-settings": {
        const kind = body.kind;
        expect(["ads", "adGroups"]).toContain(kind);
        expect(body).toEqual({
          kind,
          customerId: "22",
          grantId,
          ...(body.cursor ? { cursor: "next-" + kind } : {}),
        });
        const returned = wrongKind ? "ads" : kind;
        wrongKind = false;
        const ad =
          returned === "ads"
            ? {
                id: "55",
                name: "Autumn ad",
                status: "ENABLED",
                type: "RESPONSIVE_SEARCH_AD",
                approvalStatus: null,
                reviewStatus: "REVIEW_IN_PROGRESS",
              }
            : null;
        const item = {
          campaignId: "13",
          campaignStatus: "PAUSED",
          groupId: "44",
          groupName: "Autumn group",
          groupStatus: "ENABLED",
          groupType: "SEARCH_STANDARD",
          cpcBidMicros: "0",
          ad,
        };
        return request.fulfill({
          json: {
            account,
            fetchedAt: Date.now(),
            kind: returned,
            nextCursor: body.cursor ? null : "next-" + returned,
            items: body.cursor ? [] : [item],
          },
        });
      }
      case "campaigns":
        expect(body).toEqual({
          customerId: "22",
          grantId,
          ...(body.cursor ? { cursor: "settings-page-2" } : {}),
        });
        return request.fulfill({
          json: {
            account,
            fetchedAt: Date.now(),
            nextCursor: body.cursor ? null : "settings-page-2",
            campaigns: body.cursor
              ? []
              : [
                  {
                    id: "13",
                    name: "Autumn launch",
                    status: "PAUSED",
                    channel: "SEARCH",
                    biddingStrategy: "MANUAL_CPC",
                    budget: {
                      id: "66",
                      period: "DAILY",
                      amountMicros: "9007199254740993",
                      totalAmountMicros: null,
                      shared: true,
                    },
                  },
                ],
          },
        });
      case "assets":
        expect(body).toEqual({ customerId: "22", grantId });
        return request.fulfill({
          json: {
            account,
            assets: [{ id: "99", name: "Cover", type: "IMAGE" }],
            fetchedAt: Date.now(),
            nextCursor: null,
          },
        });
      case "disconnect":
        expect(body).toEqual({ customerId: "22", grantId });
        saved = false;
        return request.fulfill({ json: { disconnected: true } });
      default:
        throw new Error("Unexpected Google Ads call " + op);
    }
  });
  await page.goto(callback);
  if (measurement) {
    const choice = page.getByRole("checkbox", {
      name: "Request conversion measurement access",
    });
    await expect(choice).toBeEnabled();
    const box = await choice.boundingBox();
    expect(box?.width).toBeGreaterThanOrEqual(16);
    expect(box?.height).toBeGreaterThanOrEqual(16);
    await expect(choice).not.toBeChecked();
    await choice.focus();
    await page.keyboard.press("Space");
    await expect(choice).toBeChecked();
  }
  await page.getByRole("button", { name: "Continue with Google" }).click();
  return calls;
}
test("recovers lost callback and completion responses, verifies the manager route and reads saved reports", async ({
  page,
}) => {
  const calls = await setup(page);
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page).toHaveURL(callback);
  expect(
    await page.evaluate(() => JSON.stringify(sessionStorage))
  ).not.toContain("one-use");
  await page.reload();
  await button("Inspect 11").click();
  await expect(
    page.getByRole("radio", { name: "Disabled account" })
  ).toBeDisabled();
  await button("Next clients").click();
  await page.getByRole("radio", { name: "North Studio" }).check();
  await expect(page.getByText("Customer 22 through manager 11")).toBeVisible();
  await button("Save account").click();
  await expect(page.getByRole("alert")).toBeVisible();
  await page.reload();
  await expect(page.getByText("Google Ads account saved.")).toBeVisible();
  expect(calls.filter((c) => c === "callback")).toHaveLength(1);
  expect(calls.filter((c) => c === "complete")).toHaveLength(1);
  await button("Review saved accounts").click();
  await button("View report").click();
  await page.getByRole("combobox", { name: "Report level" }).click();
  await page.getByRole("option", { name: "Ad group", exact: true }).click();
  const panel = page.getByRole("region", {
    name: "Reporting for North Studio",
  });
  for (const mismatch of mismatches) {
    await button("Run report").click();
    await expect(
      panel.getByRole("alert"),
      JSON.stringify(mismatch)
    ).toBeVisible();
    await expect(panel.getByText("USD 0.000000")).toHaveCount(0);
    await expect(panel.getByRole("button", { name: "Export " })).toHaveCount(0);
  }
  await button("Run report").click();
  await expect(panel.getByRole("alert")).toHaveCount(0);
  await expect(page.getByText("USD 0.000000", { exact: true })).toBeVisible();
  await expect(
    panel.getByText("Spend so far · USD 0.000000 · 1 row")
  ).toBeVisible();
  const csv = await downloadAdReport(panel);
  expect(csv).toContain("google_ads,22,11,true,USD,UTC,adGroup,");
  expect(csv).toContain(",1,,2,Autumn,,,,0.000000,,0,0,1.25,0");
  expect(csv).not.toContain(grantId);
  await expect(
    panel.getByRole("article").getByText("1.25", { exact: true })
  ).toBeVisible();
  await expect(
    panel.getByText("Conversion value", { exact: true })
  ).toBeVisible();
  await expect(panel.getByText("USD 0", { exact: true })).toBeVisible();
  await expect(page.getByText("Unavailable", { exact: true })).toBeVisible();
  await button("Next results").click();
  await expect(panel.getByRole("alert")).toContainText("repeated");
  await expect(panel.getByRole("button", { name: "Export " })).toHaveCount(0);
  await expect(panel.getByText("Autumn · 2")).toHaveCount(0);
  await button("Run report").click();
  await expect(panel.getByText("Autumn · 2")).toBeVisible();
  const full = "Download full report (CSV)";
  const downloads: string[] = [];
  page.on("download", (file) => downloads.push(file.suggestedFilename()));
  await button(full).click();
  await expect(panel.getByRole("alert")).toContainText("repeated");
  await button(full).click();
  await expect(panel.getByRole("alert")).toContainText("Couldn’t download");
  expect(downloads).toEqual([]);
  let hold!: (value: Route) => void;
  const pending = new Promise<Route>((resolve) => {
    hold = resolve;
  });
  await page.route(api + "report", hold, { times: 1 });
  await button(full).click();
  const paused = await pending;
  await button("Cancel download").click();
  await paused.abort();
  await expect(panel.getByText("Download canceled.")).toBeVisible();
  expect(downloads).toEqual([]);
  const complete = await downloadAdReport(panel, full);
  expect(complete.trimEnd().split("\r\n")).toHaveLength(3);
  expect(complete).toContain(",1,,2,Autumn,");
  expect(complete).toContain(",1,,3,Spring,");
  expect(complete).not.toContain("batch-two");
  expect(complete).not.toContain(grantId);
  await expect(panel.getByRole("alert")).toHaveCount(0);
  await expect(
    panel.getByText("Spend so far · USD 0.000000 · 1 row")
  ).toBeVisible();
  const daily = panel.getByRole("checkbox", { name: "Group by day" });
  await daily.focus();
  await daily.press("Space");
  await expect(panel.getByRole("article")).toHaveCount(0);
  const firstDay = await panel.getByLabel("Start date").inputValue();
  const lastDay = await panel.getByLabel("End date").inputValue();
  await button("Run report").click();
  await expect(panel.locator("article time")).toHaveText(firstDay);
  const dated = await downloadAdReport(panel, full);
  expect(
    dated
      .trimEnd()
      .split("\r\n")
      .map((line) => line.split(",").at(-1))
  ).toEqual(["date", firstDay, lastDay]);
  await button("Next results").click();
  await expect(panel.locator("article time")).toHaveText(lastDay);
  await expect(
    panel.getByText("Total spend · USD 0.000000 · 2 rows")
  ).toBeVisible();
  await daily.uncheck();
  await expect(panel.getByRole("article")).toHaveCount(0);
  await panel.getByRole("combobox", { name: "Report level" }).click();
  await page.getByRole("option", { name: "Conversion actions" }).click();
  await expect(daily).toHaveCount(0);
  await button("Load conversion actions").click();
  const action = panel.getByRole("article");
  await expect(action.getByText("Order paid · 54")).toBeVisible();
  for (const value of [
    "22",
    "No",
    "0",
    "Unavailable",
    "GOOGLE_ADS_LAST_CLICK",
  ]) {
    await expect(action.getByText(value, { exact: true })).toBeVisible();
  }
  await page.getByRole("combobox", { name: "Report level" }).click();
  await page.getByRole("option", { name: "Creative library" }).click();
  await button("Load creatives").click();
  await expect(page.getByText("Cover · 99")).toBeVisible();
  await expect(panel.getByRole("button", { name: "Export " })).toHaveCount(0);
  await panel.getByRole("combobox", { name: "Report level" }).click();
  await page.getByRole("option", { name: "Campaign settings" }).click();
  await expect(panel.getByLabel("Start date")).toHaveCount(0);
  await button("Load campaigns").click();
  for (const label of [
    "Autumn launch · 13",
    "SEARCH",
    "PAUSED",
    "MANUAL_CPC",
    "Shared budget · 66",
    "USD 9007199254.740993",
  ]) {
    await expect(panel.getByText(label, { exact: true })).toBeVisible();
  }
  await button("Next results").click();
  await expect(
    panel.getByText("Google Ads returned no campaigns.")
  ).toBeVisible();
  await expect(panel.getByText("Autumn launch · 13")).toHaveCount(0);
  await panel.getByRole("combobox", { name: "Report level" }).click();
  await page.getByRole("option", { name: "Ad group settings" }).click();
  await expect(panel.getByLabel("Start date")).toHaveCount(0);
  await button("Load ad groups").click();
  await expect(panel.getByRole("alert")).toBeVisible();
  await expect(panel.getByText("Autumn ad · 55")).toHaveCount(0);
  await button("Load ad groups").click();
  for (const value of [
    "Autumn group · 44",
    "Campaign 13",
    "PAUSED",
    "ENABLED",
    "SEARCH_STANDARD",
    "USD 0.000000",
  ]) {
    await expect(panel.getByText(value, { exact: true })).toBeVisible();
  }
  await button("Next results").click();
  await expect(
    panel.getByText("Google Ads returned no ad groups.")
  ).toBeVisible();
  await panel.getByRole("combobox", { name: "Report level" }).click();
  await page.getByRole("option", { name: "Ad settings", exact: true }).click();
  await button("Load ads").click();
  for (const value of [
    "Autumn ad · 55",
    "Campaign 13 · Autumn group · 44",
    "PAUSED",
    "RESPONSIVE_SEARCH_AD",
    "REVIEW_IN_PROGRESS",
    "Unavailable",
  ]) {
    await expect(panel.getByText(value, { exact: true })).toBeVisible();
  }
  await button("Next results").click();
  await expect(panel.getByText("Google Ads returned no ads.")).toBeVisible();
  await button("Disconnect North Studio").click();
  await button("Confirm disconnect").click();
  await expect(page.getByText("No saved ad accounts.")).toBeVisible();
});
test("selects direct access and removes the proof after completion", async ({
  page,
}) => {
  await setup(page, "direct");
  await page.getByRole("button", { name: "Inspect 22" }).click();
  await page.getByRole("radio", { name: "North Studio" }).check();
  await page.getByRole("button", { name: "Save account" }).click();
  await expect(page.getByText("Google Ads account saved.")).toBeVisible();
  expect(
    await page.evaluate(() => JSON.stringify(sessionStorage))
  ).not.toContain(proof);
});
test("rejects a mismatched manager receipt and isolates a new session", async ({
  page,
}) => {
  const calls = await setup(page, "wrongReceipt");
  await page.getByRole("button", { name: "Inspect 22" }).click();
  await page.getByRole("radio", { name: "North Studio" }).check();
  await page.getByRole("button", { name: "Save account" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await page.evaluate(() => sessionStorage.setItem("fixtureSession", "other"));
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Continue with Google" })
  ).toBeEnabled();
  expect(calls).not.toContain("status");
});
test("cancels refused consent without transmitting a code", async ({
  page,
}) => {
  const calls = await setup(page, "denied");
  await expect(page.getByText("Connection cancelled.")).toBeVisible();
  expect(calls).toEqual(["start", "cancel"]);
});
test("rejects an ambiguous redirect before saving browser proof", async ({
  page,
}) => {
  const calls = await setup(page, "badLink");
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page).toHaveURL(callback);
  expect(calls).toEqual(["start"]);
  expect(
    await page.evaluate(() => JSON.stringify(sessionStorage))
  ).not.toContain(proof);
});

test("bounds a large client list and handles empty results without changing manager", async ({
  page,
}) => {
  await setup(page, "direct");
  const name = "LongCustomerName".repeat(12);
  let reads = 0;
  await page.route(api + "clients", (request) => {
    reads++;
    const { rootId, cursor } = request.request().postDataJSON();
    expect(rootId).toBe("11");
    if (cursor === "empty") {
      return request.fulfill({ json: { accounts: [], nextCursor: null } });
    }
    if (cursor) {
      throw new Error("Unknown manager cursor");
    }
    return request.fulfill({
      json: {
        accounts: Array.from({ length: 26 }, (_, i) => ({
          ...account,
          customerId: String(100 + i),
          name: i === 0 ? name : "Account " + i,
          level: "1",
          manager: i === 0,
        })),
        nextCursor: "empty",
      },
    });
  });
  await page.getByRole("button", { name: "Inspect 11" }).click();
  const radios = page.getByRole("radio");
  await expect(radios).toHaveCount(25);
  await expect(radios.first()).toBeDisabled();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth
    )
  ).toBe(true);
  const next = page.getByRole("button", { name: "Next clients" });
  await next.focus();
  await page.keyboard.press("Enter");
  await expect(radios).toHaveCount(1);
  expect(reads).toBe(1);
  await next.click();
  await expect(page.getByText("No clients on this page.")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Save account" })
  ).toBeDisabled();
  expect(reads).toBe(2);
});

const adGroup = {
  name: "Weekend breaks",
  cpcBidMicros: "1250001",
  finalUrl: "https://example.com/trips",
  keywords: [
    { text: "short trips", matchType: "EXACT" },
    { text: "weekend trips", matchType: "EXACT" },
    { text: "summer trips", matchType: "PHRASE" },
  ],
  headlines: ["Weekend Trips", "Explore Outdoors", "Stay by the Lake"],
  descriptions: ["Spend a weekend outdoors.", "Pick your next destination."],
};

test("checks exact Search terms and manager identity, then recovers a lost response after reload", async ({
  page,
}) => {
  await page.route(api + "linked", (request) =>
    request.fulfill({
      json: {
        accounts: [
          { ...account, grantId, refreshExpiresAt: null, access: "connected" },
        ],
        nextCursor: null,
      },
    })
  );
  let requests = 0;
  await page.route(api + "campaigns/search/preview", async (request) => {
    const draft = request.request().postDataJSON();
    expect(draft).toEqual({
      adGroup,
      customerId: "22",
      grantId,
      currency: "USD",
      name: "Spring",
      start: "2096-04-01",
      end: "2096-04-07",
      totalBudgetMicros: "9007199254740993",
      politicalAdvertising: "DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING",
      locationIds: ["2124", "2840"],
      languageIds: ["1000"],
    });
    requests++;
    return request.fulfill({
      json: {
        draft,
        providerName: "DL-" + "a".repeat(32) + "-Spring",
        revision: "f".repeat(64),
        loginCustomerId: requests === 1 ? "33" : "11",
        timeZone: "UTC",
        testAccount: true,
        channel: "SEARCH",
        status: "PAUSED",
        bidding: "MANUAL_CPC",
        geoTargeting: "PRESENCE",
        network: "GOOGLE_SEARCH",
        validationOnly: true,
      },
    });
  });
  await page.goto(callback);
  await page.getByRole("button", { name: "Review saved accounts" }).click();
  await page.getByText("Preview a Search campaign").click();
  const validate = page.getByRole("button", { name: "Validate draft" });
  await validate.click();
  await page.getByLabel("Campaign name").fill("Spring");
  await page.getByLabel("Start date").fill("2096-04-01");
  await page.getByLabel("End date").fill("2096-04-07");
  await page.getByLabel("Location IDs").fill("2840, 2124");
  await page.getByLabel("Language IDs").fill("1000");
  await page.getByRole("radio", { name: "No", exact: true }).check();
  const budget = page.getByLabel("Total budget (USD)");
  await budget.fill("0.0000001");
  await validate.click();
  await expect(page.getByRole("alert")).toContainText("six decimal places");
  expect(requests).toBe(0);
  await budget.fill("9007199254.740993");
  await page.getByLabel("Include a responsive Search ad").check();
  await page.getByLabel("Ad group name").fill(adGroup.name);
  await page.getByLabel("Maximum cost per click").fill("1.250001");
  await page.getByLabel("Landing page").fill(adGroup.finalUrl);
  await page
    .getByLabel("Exact match keywords")
    .fill("weekend trips\nshort trips");
  await page.getByLabel("Phrase match keywords").fill("summer trips");
  await page.getByLabel("Headlines (").fill(adGroup.headlines.join("\n"));
  await page.getByLabel("Descriptions (").fill("One line");
  await validate.click();
  await expect(page.getByRole("alert")).toContainText("distinct keywords");
  expect(requests).toBe(0);
  await page.getByLabel("Descriptions (").fill(adGroup.descriptions.join("\n"));
  await validate.click();
  await expect(page.getByRole("alert")).toContainText("Couldn’t verify");
  await validate.click();
  await expect(page.getByText("Validated paused draft")).toBeVisible();
  await expect(
    page.getByText("Customer 22 · USD 9007199254.740993 total")
  ).toBeVisible();
  await expect(page.getByText("USD 1.250001 max CPC")).toBeVisible();
  await expect(
    page.getByText("EXACT · short trips · weekend trips")
  ).toBeVisible();
  await budget.fill("20");
  await expect(page.getByText("Validated paused draft")).toHaveCount(0);
  expect(requests).toBe(2);
  const selection = { customerId: "22", grantId };
  const key = { ...selection, revision: "f".repeat(64) };
  const create = page.getByRole("button", { name: "Create paused campaign" });
  await expect(create).toHaveCount(0);
  let creates = 0;
  await page.route(api + "campaigns/search/create-paused", (request) => {
    expect(request.request().postDataJSON()).toEqual({
      ...key,
      action: "CREATE_PAUSED",
    });
    creates++;
    return request.fulfill({ status: 503, json: { message: "lost reply" } });
  });
  const requestedAt = "2096-03-29T00:00:00Z";
  await page.route(api + "campaigns/search/history", (request) => {
    expect(request.request().postDataJSON()).toEqual(selection);
    return request.fulfill({
      json: {
        entries: [
          {
            name: "Spring",
            requestedAt,
            state: { ...key, phase: "uncertain" },
          },
        ],
        nextCursor: null,
      },
    });
  });
  await page.route(api + "campaigns/search/reconcile", (request) => {
    expect(request.request().postDataJSON()).toEqual(key);
    return request.fulfill({
      json: {
        ...key,
        phase: "paused",
        campaignId: "88",
        budgetId: "99",
        confirmedAt: requestedAt,
      },
    });
  });
  await budget.fill("9007199254.740993");
  await validate.click();
  await expect(create).toBeVisible();
  expect(creates).toBe(0);
  await create.click();
  await expect(page.getByText("Couldn’t confirm creation")).toBeVisible();
  await expect(create).toHaveCount(0);
  await page.reload();
  await page.getByRole("button", { name: "Review saved accounts" }).click();
  await page.getByText("Preview a Search campaign").click();
  await page.getByRole("button", { name: "View submitted campaigns" }).click();
  await expect(page.getByText("Creation unconfirmed")).toBeVisible();
  await page.getByRole("button", { name: "Check Google" }).click();
  await expect(page.getByText("Campaign 88 confirmed paused")).toBeVisible();
  await expect(page.getByRole("button", { name: "Check Google" })).toHaveCount(
    0
  );
  expect(creates).toBe(1);
});

test("separates approval from activation, recovers an uncertain activation and pauses", async ({
  page,
}) => {
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const selection = { customerId: "22", grantId };
  const key = { ...selection, revision: "d".repeat(64) };
  const terms = { ...key, campaignId: "88", budgetId: "99" };
  const confirmedAt = "2096-03-30T00:00:00Z";
  const draft = {
    ...selection,
    currency: "USD",
    name: "Campaign",
    adGroup,
    totalBudgetMicros: "120000001",
    start: "2096-04-01",
    end: "2096-04-07",
    locationIds: ["2840"],
    languageIds: ["1000"],
    politicalAdvertising: "DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING",
  };
  const spend = {
    ...terms,
    currency: draft.currency,
    totalBudgetMicros: draft.totalBudgetMicros,
  };
  const base = api + "campaigns/search/";
  let mismatch = true;
  let approvalId = "";
  let activations = 0;
  let staleRevoke = true;
  let approvalTime = "2096-03-30T00:00:00Z";
  await page.clock.setFixedTime(new Date(approvalTime));
  const paused = { ...terms, phase: "paused", confirmedAt };
  await page.route(api + "linked", (request) =>
    request.fulfill({
      json: {
        accounts: [
          { ...account, grantId, refreshExpiresAt: null, access: "connected" },
        ],
        nextCursor: null,
      },
    })
  );
  await page.route(base + "history", (request) =>
    request.fulfill({
      json: {
        entries: [
          { name: draft.name, requestedAt: confirmedAt, state: paused },
        ],
        nextCursor: null,
      },
    })
  );
  await page.route(base + "spend/review", (request) => {
    expect(request.request().postDataJSON()).toEqual(key);
    return request.fulfill({
      json: {
        ...terms,
        draft,
        providerName: "DL-" + "b".repeat(32) + "-Campaign",
        timeZone: "UTC",
        loginCustomerId: mismatch ? "55" : "11",
        testAccount: true,
        latest: null,
      },
    });
  });
  const decision = {
    ...spend,
    approvedBy: "owner",
    approvedAt: confirmedAt,
    expiresAt: "2096-03-30T00:15:00Z",
    usedAt: null,
  };
  const previous = "11111111-1111-4111-8111-111111111111";
  let wrongCampaign = true;
  await page.route(base + "spend/audit", (request) => {
    const { kind, after, ...scope } = request.request().postDataJSON();
    expect(scope).toEqual(key);
    if (kind === "changes") {
      expect(after).toBeUndefined();
      return request.fulfill({
        json: {
          ...terms,
          kind,
          entries: [
            {
              changeId: previous,
              approvalId: previous,
              desiredStatus: "ENABLED",
              requestedBy: "operator",
              requestedAt: confirmedAt,
              confirmedAt: null,
              confirmedBy: null,
            },
          ],
          nextCursor: null,
        },
      });
    }
    expect(kind).toBe("approvals");
    if (after) {
      expect(after).toBe(previous);
      return request.fulfill({
        json: { ...terms, kind, entries: [], nextCursor: null },
      });
    }
    return request.fulfill({
      json: {
        ...terms,
        kind,
        entries: [
          {
            ...decision,
            campaignId: wrongCampaign ? "44" : terms.campaignId,
            approvalId: previous,
            status: "revoked",
            revokedAt: confirmedAt,
            revokedBy: "operator",
          },
        ],
        nextCursor: previous,
      },
    });
  });
  await page.route(base + "spend/approve", (request) => {
    const body = request.request().postDataJSON();
    expect(body.approvalId).not.toBe(approvalId);
    approvalId = body.approvalId;
    expect(body).toEqual({ ...spend, approvalId, action: "APPROVE_SPEND" });
    return request.fulfill({
      json: {
        ...decision,
        approvalId,
        approvedAt: approvalTime,
        expiresAt: new Date(Date.parse(approvalTime) + 900_000).toISOString(),
        status: "approved",
        revokedAt: null,
        revokedBy: null,
      },
    });
  });
  await page.route(base + "spend/revoke", (request) => {
    expect(request.request().postDataJSON()).toEqual({
      ...key,
      approvalId,
      action: "REVOKE_SPEND",
    });
    return request.fulfill({
      json: {
        ...decision,
        approvalId,
        status: staleRevoke ? "approved" : "revoked",
        revokedBy: "owner",
        revokedAt: confirmedAt,
      },
    });
  });
  await page.route(base + "activate", (request) => {
    activations++;
    expect(request.request().postDataJSON()).toEqual({
      ...spend,
      approvalId,
      action: "ACTIVATE",
    });
    return request.fulfill({
      json: { ...terms, phase: "activation_uncertain", changeId: approvalId },
    });
  });
  await page.route(base + "change/reconcile", (request) => {
    expect(request.request().postDataJSON()).toEqual({
      ...key,
      campaignId: "88",
      changeId: approvalId,
    });
    return request.fulfill({
      json: { ...terms, phase: "enabled", confirmedAt },
    });
  });
  await page.route(base + "pause", (request) => {
    expect(request.request().postDataJSON()).toEqual({
      ...key,
      campaignId: "88",
      changeId: expect.any(String),
      action: "PAUSE",
    });
    return request.fulfill({ json: paused });
  });
  await page.goto(callback);
  await button("Review saved accounts").click();
  await page.getByText("Preview a Search campaign").click();
  await button("View submitted campaigns").click();
  await button("Approval history").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alert")).toContainText(
    "Couldn’t verify this campaign’s history"
  );
  await expect(page.getByText("Revoked by operator")).toHaveCount(0);
  wrongCampaign = false;
  await button("Approval history").click();
  await expect(page.getByText("USD 120.000001 · revoked")).toBeVisible();
  await expect(page.getByText("Revoked by operator")).toBeVisible();
  await button("Older records").click();
  await expect(page.getByText("No records for this campaign.")).toBeVisible();
  await button("Activation and pause history").click();
  await expect(
    page.getByText("Activation requested by operator")
  ).toBeVisible();
  await expect(page.getByText("No confirmation recorded")).toBeVisible();
  await button("Hide history").click();
  await expect(page.getByText("No confirmation recorded")).toHaveCount(0);
  await button("Review spend").click();
  await expect(page.getByRole("alert")).toContainText(
    "Couldn’t verify this decision"
  );
  await expect(button("Approve total spend")).toHaveCount(0);
  mismatch = false;
  await button("Review spend").click();
  await expect(page.getByText("USD 120.000001 total")).toBeVisible();
  await expect(page.getByText(adGroup.finalUrl)).toBeVisible();
  await expect(page.getByText("PHRASE · summer trips")).toBeVisible();
  await expect(button("Activate campaign")).toHaveCount(0);
  await button("Approve total spend").click();
  await button("Revoke approval").click();
  await expect(page.getByRole("alert")).toContainText(
    "Couldn’t verify this decision"
  );
  await expect(button("Activate campaign")).toHaveCount(0);
  staleRevoke = false;
  await button("Review spend").click();
  await button("Approve total spend").click();
  await button("Revoke approval").click();
  await expect(page.getByText("Previous approval revoked.")).toBeVisible();
  await button("Approve total spend").click();
  await expect(button("Activate campaign")).toBeVisible();
  approvalTime = decision.expiresAt;
  await page.clock.setFixedTime(new Date(approvalTime));
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange"))
  );
  await expect(page.getByText("Previous approval expired.")).toBeVisible();
  await expect(button("Activate campaign")).toHaveCount(0);
  await expect(button("Revoke approval")).toHaveCount(0);
  expect(activations).toBe(0);
  await button("Approve total spend").click();
  await expect(button("Activate campaign")).toBeVisible();
  expect(activations).toBe(0);
  await button("Activate campaign").click();
  await expect(page.getByText("Activation unconfirmed")).toBeVisible();
  await expect(button("Activate campaign")).toHaveCount(0);
  await button("Check status at Google").click();
  await expect(page.getByText("Campaign 88 confirmed enabled")).toBeVisible();
  await button("Pause campaign").click();
  await expect(page.getByText("Campaign 88 confirmed paused")).toBeVisible();
  expect(activations).toBe(1);
});

test("requests conversion measurement only by explicit choice and resets on denial", async ({
  page,
}) => {
  const calls = await setup(page, "denied", true);
  await expect(page.getByText("Connection cancelled.")).toBeVisible();
  await expect(
    page.getByRole("checkbox", {
      name: "Request conversion measurement access",
    })
  ).not.toBeChecked();
  expect(calls).toEqual(["start", "cancel"]);
});
test("rejects client pages from another manager before showing a selection", async ({
  page,
}) => {
  await setup(page, "direct");
  const inspect = page.getByRole("button", { name: "Inspect 11" });
  const mismatch = (request: Route) =>
    request.fulfill({
      json: {
        accounts: [
          {
            ...account,
            loginCustomerId: "33",
            level: "1",
            name: "Other agency",
          },
        ],
        nextCursor: null,
      },
    });
  await page.route(api + "clients", mismatch, { times: 1 });
  await inspect.click();
  await expect(page.getByRole("alert")).toBeVisible();
  const foreign = page.getByRole("radio", { name: "Other agency" });
  await expect(foreign).toHaveCount(0);
  await inspect.click();
  const next = page.getByRole("button", { name: "Next clients" });
  await expect(next).toBeEnabled();
  await page.route(api + "clients", mismatch, { times: 1 });
  await next.click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(foreign).toHaveCount(0);
  await next.click();
  await expect(page.getByRole("radio", { name: "North Studio" })).toBeEnabled();
});
