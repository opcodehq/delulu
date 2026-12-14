import { expect, type Page, test } from "@playwright/test";
import { fixtureOrigin } from "../fixture-origin";
import { downloadAdReport } from "./download-ad-report";
import { guardFixtureRequests } from "./fixture-guards";

guardFixtureRequests();
const callback = fixtureOrigin + "/__meta";
const state = "s".repeat(43);
const proof = "p".repeat(43);
const attemptId = "be9b3948-2464-4376-bd6b-dbaad03692e2";
const account = {
  id: "act_42",
  name: "North Studio",
  currency: "USD",
  timeZone: "UTC",
  status: 1,
};
const apiPath = "/v1/workspaces/workspace_a/advertising/meta/";
async function setup(
  page: Page,
  response = "code=one-use",
  mode: "report" | "manage" | "unexpected" = "report"
) {
  const calls: string[] = [];
  const commands: unknown[] = [];
  const dialog = new URL("https://www.facebook.com/v25.0/dialog/oauth");
  dialog.search = new URLSearchParams({
    state,
    scope: mode === "report" ? "ads_read" : "ads_read,ads_management",
    redirect_uri: callback,
    response_type: "code",
    client_id: "123",
  }).toString();
  await page.route("https://www.facebook.com/**", (route) =>
    route.fulfill({
      status: 302,
      headers: { location: callback + "?state=" + state + "&" + response },
    })
  );
  await page.route(fixtureOrigin + apiPath + "*", async (route) => {
    const request = route.request();
    const operation = request.url().split(apiPath)[1];
    calls.push(operation);
    expect(request.method()).toBe("POST");
    expect(request.headers().authorization).toBe("Bearer fixture");
    const body = request.postDataJSON();
    if (operation !== "start") {
      expect(body).toMatchObject({ attemptId, proof });
    }
    switch (operation) {
      case "start":
        expect(body).toEqual(mode === "manage" ? { mode: "manage" } : {});
        return route.fulfill({
          json: {
            attemptId,
            proof,
            url: dialog.href,
            expiresAt: "2026-10-02T12:10:00.000Z",
          },
        });
      case "callback":
        expect(body).toEqual({ attemptId, proof, code: "one-use", state });
        return route.abort();
      case "status":
        return route.fulfill({
          json: { phase: commands.length ? "selecting" : "received" },
        });
      case "resume":
        return route.fulfill({
          json: {
            phase: "selecting",
            ...(mode === "manage" ? { management: true } : {}),
          },
        });
      case "accounts":
        return route.fulfill({
          json:
            body.cursor === "sealed"
              ? { accounts: [account], nextCursor: null }
              : { accounts: [], nextCursor: "sealed" },
        });
      case "complete":
        commands.push(body);
        if (commands.length === 1) {
          return route.abort();
        }
        return route.fulfill({
          json: {
            accountIds: body.accountIds,
            completionId: body.completionId,
          },
        });
      case "cancel":
        return route.fulfill({ json: { phase: "cancelled" } });
      default:
        throw new Error("Unexpected operation");
    }
  });
  return { calls, commands };
}
test("recovers a lost callback and a lost completion without replaying the code or changing the selection", async ({
  page,
}) => {
  const { calls, commands } = await setup(page);
  await page.goto("/__meta");
  await page.getByRole("button", { name: "Continue with Meta" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page).toHaveURL(callback);
  expect(
    await page.evaluate(() => JSON.stringify(sessionStorage))
  ).not.toContain("one-use");
  await page.reload();
  await page.getByRole("button", { name: "Load more accounts" }).click();
  await page
    .getByRole("checkbox", { name: "North Studio", exact: false })
    .check();
  await page.getByRole("button", { name: "Connect selected (1)" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await page.reload();
  await expect(page.getByText("act_42", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Connect selected (1)" }).click();
  await expect(page.getByText("Account selection saved.")).toBeVisible();
  expect(commands).toHaveLength(2);
  expect(commands[0]).toEqual(commands[1]);
  expect(commands[0]).toMatchObject({ accountIds: ["act_42"] });
  expect(calls).toEqual([
    "start",
    "callback",
    "status",
    "resume",
    "accounts",
    "accounts",
    "complete",
    "status",
    "complete",
  ]);
  expect(
    await page.evaluate(() => JSON.stringify(sessionStorage))
  ).not.toContain(proof);
});
test("strips callback secrets and never falls back to session identity after proof loss", async ({
  page,
}) => {
  const { calls } = await setup(page);
  await page.goto("/__meta?code=one-use&state=" + state);
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page).toHaveURL(callback);
  await page.getByRole("button", { name: "Check status" }).click();
  await expect(
    page.getByRole("button", { name: "Continue with Meta" })
  ).toBeEnabled();
  expect(calls).toEqual([]);
});

test("cancels a matching provider denial without trying to exchange a code", async ({
  page,
}) => {
  const { calls } = await setup(page, "error=access_denied");
  await page.goto("/__meta");
  await page.getByRole("button", { name: "Continue with Meta" }).click();
  await expect(page.getByText("Connection cancelled.")).toBeVisible();
  await expect(page).toHaveURL(callback);
  expect(calls).toEqual(["start", "cancel"]);
  expect(
    await page.evaluate(() => JSON.stringify(sessionStorage))
  ).not.toContain(proof);
});
test("rejects duplicate state and refuses to recover across sessions", async ({
  page,
}) => {
  const { calls } = await setup(page, "state=" + state + "&code=one-use");
  await page.goto("/__meta");
  await page.getByRole("button", { name: "Continue with Meta" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page).toHaveURL(callback);
  expect(calls).toEqual(["start"]);
  await page.evaluate(() =>
    sessionStorage.setItem("fixtureSession", "another-session")
  );
  await page.goto("/__meta?code=one-use&state=" + state);
  await expect(page.getByRole("alert")).toBeVisible();
  await page.getByRole("button", { name: "Check status" }).click();
  await expect(
    page.getByRole("button", { name: "Continue with Meta" })
  ).toBeEnabled();
  expect(calls).toEqual(["start"]);
});

test("review, cancel and disconnect only the selected advertising grant", async ({
  page,
}) => {
  const grantId = "28a94236-04b1-4109-89bf-ab7bd9656d3f";
  const saved = {
    ...account,
    grantId,
    access: "connected",
    mode: "report",
    expiresAt: "2027-01-01T00:00:00Z",
  };
  const removed: unknown[] = [];
  await page.route(fixtureOrigin + apiPath + "*", async (route) => {
    const request = route.request();
    expect(request.headers().authorization).toBe("Bearer fixture");
    if (request.url().endsWith("/disconnect")) {
      removed.push(request.postDataJSON());
      return route.fulfill({ json: { disconnected: true } });
    }
    expect(request.url()).toBe(fixtureOrigin + apiPath + "linked");
    const second = request.postDataJSON().after === "act_42";
    return route.fulfill({
      json: second
        ? {
            accounts: [
              {
                ...saved,
                id: "act_77",
                name: "East Studio",
                access: "expired",
              },
            ],
            nextCursor: null,
          }
        : { accounts: [saved], nextCursor: removed.length ? null : "act_42" },
    });
  });
  await page.goto("/__meta");
  await page.getByRole("button", { name: "Review saved accounts" }).click();
  await expect(
    page.getByText("North Studio", { exact: false }).first()
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Campaign history" })
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Next accounts" }).click();
  await expect(
    page.getByText("Authorization expired", { exact: false })
  ).toBeVisible();
  const disconnect = page.getByRole("button", {
    name: "Disconnect East Studio",
  });
  await disconnect.click();
  await page.getByRole("button", { name: "Keep account" }).click();
  expect(removed).toHaveLength(0);
  await disconnect.click();
  await page.getByRole("button", { name: "Confirm disconnect" }).click();
  await expect(page.getByText("Account disconnected.")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Disconnect North Studio" })
  ).toBeVisible();
  expect(removed).toEqual([{ accountId: "act_77", grantId }]);
});

test("a lost disconnect response requires a fresh account list without repeating removal", async ({
  page,
}) => {
  let removals = 0;
  await page.route(fixtureOrigin + apiPath + "*", async (route) => {
    if (route.request().url().endsWith("/disconnect")) {
      removals++;
      return route.abort();
    }
    return route.fulfill({
      json: {
        accounts: removals
          ? []
          : [
              {
                ...account,
                grantId: "28a94236-04b1-4109-89bf-ab7bd9656d3f",
                access: "retired",
                mode: "report",
                expiresAt: "2027-01-01T00:00:00Z",
              },
            ],
        nextCursor: null,
      },
    });
  });
  await page.goto("/__meta");
  const review = page.getByRole("button", { name: "Review saved accounts" });
  await review.click();
  await page.getByRole("button", { name: "Disconnect North Studio" }).click();
  await page.getByRole("button", { name: "Confirm disconnect" }).click();
  await expect(
    page.getByText("Couldn’t verify these connections.", { exact: false })
  ).toBeVisible();
  await review.click();
  await expect(page.getByText("No saved ad accounts.")).toBeVisible();
  expect(removals).toBe(1);
});

test("reports preserve spend precision, real zeros, missing clicks and the account time zone", async ({
  page,
}) => {
  const grantId = "28a94236-04b1-4109-89bf-ab7bd9656d3f";
  const saved = {
    ...account,
    grantId,
    access: "connected",
    mode: "report",
    expiresAt: "2027-01-01T00:00:00Z",
    timeZone: "Asia/Kolkata",
  };
  const query = {
    accountId: account.id,
    grantId,
    level: "campaign",
    since: "2026-02-01",
    until: "2026-02-28",
  };
  let wrongAccount = true;
  const requests: unknown[] = [];
  await page.route(fixtureOrigin + apiPath + "*", async (route) => {
    const request = route.request();
    if (request.url().endsWith("/linked")) {
      return route.fulfill({ json: { accounts: [saved], nextCursor: null } });
    }
    if (request.url().endsWith("/ads")) {
      const payload = request.postDataJSON();
      expect(payload).toEqual({
        accountId: account.id,
        grantId,
        ...(payload.cursor ? { cursor: "ads-2" } : {}),
      });
      const accountId = wrongAccount ? "act_999999" : account.id;
      wrongAccount = false;
      const ad = {
        id: "88",
        campaignId: "22",
        adSetId: "44",
        name: "Launch trailer",
        status: "ACTIVE",
        effectiveStatus: "ADSET_PAUSED",
      };
      return route.fulfill({
        json: {
          accountId,
          fetchedAt: "2026-03-01T00:00:00Z",
          ads: payload.cursor
            ? [{ ...ad, id: "89", name: null, creative: null }]
            : [
                {
                  ...ad,
                  creative: {
                    id: "99",
                    name: "Studio opening",
                    status: "ACTIVE",
                    objectType: "VIDEO",
                  },
                },
              ],
          nextCursor: payload.cursor ? null : "ads-2",
        },
      });
    }
    if (request.url().endsWith("/campaigns")) {
      const payload = request.postDataJSON();
      expect(payload).toEqual({
        accountId: account.id,
        grantId,
        ...(payload.cursor ? { cursor: "campaigns-2" } : {}),
      });
      return route.fulfill({
        json: {
          accountId: account.id,
          currency: "USD",
          fetchedAt: "2026-03-01T00:00:00Z",
          nextCursor: payload.cursor ? null : "campaigns-2",
          campaigns: payload.cursor
            ? []
            : [
                {
                  id: "22",
                  name: "Summer sale",
                  objective: "OUTCOME_SALES",
                  status: "ACTIVE",
                  effectiveStatus: "WITH_ISSUES",
                  dailyBudgetMinor: "0",
                  lifetimeBudgetMinor: null,
                  buyingType: "AUCTION",
                  bidStrategy: "LOWEST_COST_WITHOUT_CAP",
                },
              ],
        },
      });
    }
    if (request.url().endsWith("/ad-sets")) {
      const payload = request.postDataJSON();
      expect(payload).toEqual({
        accountId: account.id,
        grantId,
        ...(payload.cursor ? { cursor: "sets-page-2" } : {}),
      });
      return route.fulfill({
        json: {
          accountId: account.id,
          currency: "USD",
          fetchedAt: "2026-03-01T00:00:00Z",
          nextCursor: payload.cursor ? null : "sets-page-2",
          adSets: payload.cursor
            ? []
            : [
                {
                  id: "44",
                  campaignId: "22",
                  name: "Opening week",
                  status: "ACTIVE",
                  effectiveStatus: "CAMPAIGN_PAUSED",
                  dailyBudgetMinor: "0",
                  lifetimeBudgetMinor: "12345678901234567890",
                  billingEvent: "IMPRESSIONS",
                  optimizationGoal: "REACH",
                  countries: ["US", "CA"],
                  publisherPlatforms: null,
                },
              ],
        },
      });
    }
    if (request.url().endsWith("/creatives")) {
      expect(request.postDataJSON()).toEqual({
        accountId: account.id,
        grantId,
      });
      return route.fulfill({
        json: {
          accountId: account.id,
          creatives: [
            {
              id: "99",
              name: "Studio opening",
              status: "ACTIVE",
              objectType: "VIDEO",
            },
          ],
          fetchedAt: "2026-03-01T00:00:00Z",
          nextCursor: null,
        },
      });
    }
    expect(request.url()).toBe(fixtureOrigin + apiPath + "report");
    const payload = request.postDataJSON();
    requests.push(payload);
    return route.fulfill({
      json: {
        breakdown: payload.breakdown,
        accountId: account.id,
        currency: "USD",
        timeZone: saved.timeZone,
        level: "campaign",
        since: requests.length === 1 ? "2026-01-31" : query.since,
        until: query.until,
        fetchedAt: "2026-03-01T00:00:00Z",
        rows: payload.cursor
          ? []
          : [
              {
                id: "22",
                ...(payload.breakdown ? { date: query.since } : {}),
                name: "=Launch",
                campaignId: "22",
                adSetId: null,
                spend: "123456789012345678.90",
                clicks: null,
                impressions: "0",
                attributionSetting: "7d_click",
                actions: [
                  {
                    type: "purchase",
                    count: "1.25",
                    value: "9007199254740993.55",
                  },
                  { type: "lead", count: "0", value: null },
                ],
              },
            ],
        nextCursor: requests.length === 3 || !payload.cursor ? "opaque" : null,
      },
    });
  });
  await page.goto("/__meta");
  await page.getByRole("button", { name: "Review saved accounts" }).click();
  await page.getByRole("button", { name: "View report" }).click();
  await expect(
    page.getByRole("button", { name: "Preview campaign" })
  ).toHaveCount(0);
  const report = page.getByRole("region", {
    name: "Reporting for North Studio",
  });
  await expect(
    report.getByText("Both dates included · Asia/Kolkata")
  ).toBeVisible();
  await report.getByLabel("End date").fill("2026-02-28");
  await report.getByLabel("Start date").fill("2026-03-01");
  const run = report.getByRole("button", { name: "Run report" });
  await expect(run).toBeDisabled();
  await report.getByLabel("Start date").fill("2026-02-01");
  await report.getByRole("combobox", { name: "Report level" }).click();
  await expect(
    page.getByRole("option", { name: "Conversion actions" })
  ).toHaveCount(0);
  await page.getByRole("option", { name: "Campaign", exact: true }).click();
  await run.click();
  await expect(report.getByRole("alert")).toBeVisible();
  await expect(report.getByText("USD 123456789012345678.90")).toHaveCount(0);
  await expect(report.getByRole("button", { name: "Export " })).toHaveCount(0);
  await run.click();
  await expect(
    report.getByText("USD 123456789012345678.90", { exact: true })
  ).toBeVisible();
  await expect(
    report.getByText("Spend so far · USD 123456789012345678.90 · 1 row")
  ).toBeVisible();
  const csv = await downloadAdReport(report);
  expect(csv).toContain(
    "meta,act_42,,,USD,Asia/Kolkata,campaign,2026-02-01,2026-02-28,"
  );
  expect(csv).toContain("123456789012345678.90,0,,7d_click");
  expect(csv).toContain("9007199254740993.55");
  expect(csv).toContain("'=Launch");
  expect(csv).not.toContain("opaque");
  await expect(report.getByText("0", { exact: true })).toBeVisible();
  await expect(report.getByText("Unavailable", { exact: true })).toBeVisible();
  await expect(report.getByText("7d_click")).toBeVisible();
  await report.getByText("Actions by type").click();
  await expect(report.getByText("purchase", { exact: true })).toBeVisible();
  await expect(report.getByText("Count 1.25", { exact: true })).toBeVisible();
  await expect(
    report.getByText("Value USD 9007199254740993.55", { exact: true })
  ).toBeVisible();
  await expect(report.getByText("Count 0", { exact: true })).toBeVisible();
  await expect(
    report.getByText("Value unavailable", { exact: true })
  ).toBeVisible();
  await report.getByRole("button", { name: "Next results" }).click();
  await expect(report.getByRole("alert")).toContainText("repeated");
  await expect(report.getByRole("button", { name: "Export " })).toHaveCount(0);
  const retry = report.getByRole("button", { name: "Retry next results" });
  await expect(retry).toBeVisible();
  expect((await retry.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await retry.focus();
  await expect(retry).toBeFocused();
  await retry.press("Enter");
  await expect(
    report.getByText("Total spend · USD 123456789012345678.90 · 1 row")
  ).toBeVisible();
  await expect(report.getByRole("button", { name: "Export " })).toHaveCount(0);
  const complete = await downloadAdReport(report, "Download full report (CSV)");
  expect(complete).toEqual(csv);
  expect(requests).toEqual([
    query,
    query,
    { ...query, cursor: "opaque" },
    { ...query, cursor: "opaque" },
    query,
    { ...query, cursor: "opaque" },
  ]);
  const daily = report.getByRole("checkbox", { name: "Group by day" });
  await daily.check();
  await run.click();
  await expect(report.locator("article time")).toHaveText(query.since);
  expect(requests.at(-1)).toEqual({ ...query, breakdown: "day" });
  await daily.uncheck();
  await report.getByRole("combobox", { name: "Report level" }).click();
  await page.getByRole("option", { name: "Creative library" }).click();
  await expect(report.getByLabel("Start date")).toHaveCount(0);
  await report.getByRole("button", { name: "Load creatives" }).click();
  await expect(report.getByText("Studio opening · 99")).toBeVisible();
  await expect(report.getByText("VIDEO · ACTIVE")).toBeVisible();
  await report.getByRole("combobox", { name: "Report level" }).click();
  await page.getByRole("option", { name: "Campaign settings" }).click();
  await expect(report.getByLabel("Start date")).toHaveCount(0);
  await report.getByRole("button", { name: "Load campaigns" }).click();
  for (const value of [
    "Summer sale · 22",
    "OUTCOME_SALES",
    "WITH_ISSUES",
    "0",
    "Unavailable",
    "AUCTION",
    "LOWEST_COST_WITHOUT_CAP",
  ]) {
    await expect(report.getByText(value, { exact: true })).toBeVisible();
  }
  await report.getByRole("button", { name: "Next results" }).click();
  await expect(report.getByText("Meta returned no campaigns.")).toBeVisible();
  await expect(report.getByText("Summer sale · 22")).toHaveCount(0);
  await report.getByRole("combobox", { name: "Report level" }).click();
  await page.getByRole("option", { name: "Ad set settings" }).click();
  await expect(report.getByLabel("Start date")).toHaveCount(0);
  await report.getByRole("button", { name: "Load ad sets" }).click();
  await expect(report.getByText("Opening week · 44")).toBeVisible();
  for (const value of [
    "CAMPAIGN_PAUSED",
    "ACTIVE",
    "0",
    "12345678901234567890",
    "US, CA",
    "Unavailable",
  ]) {
    await expect(report.getByText(value, { exact: true })).toBeVisible();
  }
  await report.getByRole("button", { name: "Next results" }).click();
  await expect(report.getByText("Meta returned no ad sets.")).toBeVisible();
  await expect(report.getByText("Opening week · 44")).toHaveCount(0);
  await report.getByRole("combobox", { name: "Report level" }).click();
  await page.getByRole("option", { name: "Ad settings", exact: true }).click();
  await expect(report.getByLabel("Start date")).toHaveCount(0);
  const loadAds = report.getByRole("button", { name: "Load ads", exact: true });
  await loadAds.click();
  await expect(report.getByRole("alert")).toBeVisible();
  await expect(report.getByText("Launch trailer · 88")).toHaveCount(0);
  await loadAds.click();
  await expect(report.getByRole("alert")).toHaveCount(0);
  for (const value of [
    "Launch trailer · 88",
    "Campaign 22 · Ad set 44",
    "ADSET_PAUSED",
    "Studio opening · 99",
    "VIDEO · ACTIVE",
  ]) {
    await expect(report.getByText(value, { exact: true })).toBeVisible();
  }
  await report.getByRole("button", { name: "Next results" }).click();
  await expect(report.getByText("Ad · 89")).toBeVisible();
  await expect(report.getByText("Creative unavailable")).toBeVisible();
  await expect(report.getByText("Studio opening · 99")).toHaveCount(0);
  await expect(report.getByText("Spend", { exact: true })).toHaveCount(0);
});

test("keeps management explicit across callback recovery", async ({ page }) => {
  const { calls } = await setup(page, "code=one-use", "manage");
  await page.goto("/__meta");
  const optIn = page.getByRole("checkbox", {
    name: "Request campaign management access",
  });
  await expect(optIn).not.toBeChecked();
  await optIn.check();
  await page.getByRole("button", { name: "Continue with Meta" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await page.reload();
  await expect(
    page.getByText("Only active accounts where you can advertise")
  ).toBeVisible();
  await expect(optIn).toHaveCount(0);
  expect(calls).toEqual(["start", "callback", "status", "resume", "accounts"]);
});
test("refuses unexpected management permission in a reporting redirect", async ({
  page,
}) => {
  const { calls } = await setup(page, "code=one-use", "unexpected");
  await page.goto("/__meta");
  await page.getByRole("button", { name: "Continue with Meta" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  expect(calls).toEqual(["start"]);
  expect(
    await page.evaluate(() => JSON.stringify(sessionStorage))
  ).not.toContain(proof);
});

test("management validates only the current draft for the selected account", async ({
  page,
}) => {
  const grantId = "28a94236-04b1-4109-89bf-ab7bd9656d3f";
  const requests: unknown[] = [];
  await page.route(fixtureOrigin + apiPath + "linked", (route) =>
    route.fulfill({
      json: {
        accounts: [
          {
            ...account,
            grantId,
            access: "connected",
            mode: "manage",
            expiresAt: "2027-01-01T00:00:00Z",
          },
        ],
        nextCursor: null,
      },
    })
  );
  await page.route(fixtureOrigin + apiPath + "campaigns/preview", (route) => {
    const draft = route.request().postDataJSON();
    requests.push(draft);
    return route.fulfill({
      json: {
        draft: requests.length === 1 ? { ...draft, name: "Other" } : draft,
        revision: "a".repeat(64),
        status: "PAUSED",
        validationOnly: true,
        buyingType: "AUCTION",
        bidStrategy: "LOWEST_COST_WITHOUT_CAP",
        timeZone: "UTC",
      },
    });
  });
  await page.goto("/__meta");
  await page.getByRole("button", { name: "Review saved accounts" }).click();
  await page.getByRole("button", { name: "Preview campaign" }).click();
  await page.getByLabel("Campaign name").fill("Open studio");
  await page.getByLabel("Lifetime budget").fill("9007199254740993");
  await page.getByLabel("Housing").check();
  const validate = page.getByRole("button", { name: "Validate with Meta" });
  await validate.click();
  await expect(page.getByText("unique two-letter country codes")).toBeVisible();
  expect(requests).toEqual([]);
  await page.getByLabel("Countries for special").fill("us, ca");
  await validate.click();
  await expect(page.getByText("preview differs")).toBeVisible();
  await validate.click();
  await expect(page.getByText("No campaign was created")).toBeVisible();
  expect(requests[1]).toEqual({
    grantId,
    accountId: account.id,
    currency: "USD",
    name: "Open studio",
    objective: "OUTCOME_TRAFFIC",
    lifetimeBudgetMinor: "9007199254740993",
    categories: ["HOUSING"],
    categoryCountries: ["CA", "US"],
  });
  const create = page.getByRole("button", { name: "Create paused campaign" });
  await expect(create).toBeVisible();
  await page.getByLabel("Campaign name").fill("New draft");
  await expect(page.getByText("No campaign was created")).toHaveCount(0);

  await expect(create).toHaveCount(0);
  const key = { accountId: account.id, grantId, revision: "a".repeat(64) };
  const submissions: unknown[] = [];
  await page.route(
    fixtureOrigin + apiPath + "campaigns/create-paused",
    (route) => {
      submissions.push(route.request().postDataJSON());
      return route.fulfill({ status: 503, json: {} });
    }
  );
  await page.route(fixtureOrigin + apiPath + "campaigns/history", (route) => {
    expect(route.request().postDataJSON()).toEqual({
      accountId: account.id,
      grantId,
    });
    return route.fulfill({
      json: {
        items: [
          {
            state: { ...key, phase: "uncertain" },
            name: "New draft",
            currency: "USD",
            lifetimeBudgetMinor: "9007199254740993",
            requestedAt: "2026-12-13T04:30:00Z",
          },
        ],
        nextCursor: null,
      },
    });
  });
  await page.route(fixtureOrigin + apiPath + "campaigns/reconcile", (route) => {
    expect(route.request().postDataJSON()).toEqual(key);
    return route.fulfill({
      json: {
        ...key,
        phase: "paused",
        campaignId: "888",
        confirmedAt: "2026-12-13T04:30:30Z",
      },
    });
  });
  await validate.click();
  await create.click();
  await expect(page.getByText("Couldn’t confirm creation")).toBeVisible();
  await expect(create).toHaveCount(0);
  expect(submissions).toEqual([
    { ...key, action: "CREATE_PAUSED", draft: requests[2] },
  ]);
  await page.reload();
  await page.getByRole("button", { name: "Review saved accounts" }).click();
  await page.getByRole("button", { name: "Campaign history" }).click();
  await expect(page.getByText("Creation is unconfirmed")).toBeVisible();
  await page.getByRole("button", { name: "Check creation status" }).click();
  await expect(
    page.getByText("Campaign 888 was confirmed paused")
  ).toBeVisible();
  expect(submissions).toHaveLength(1);
});

test("reviewing a paused Meta budget recovers a lost decision without repeating approval", async ({
  page,
}, testInfo) => {
  const grantId = "28a94236-04b1-4109-89bf-ab7bd9656d3f";
  const key = { grantId, accountId: account.id, revision: "a".repeat(64) };
  const campaignId = "888";
  const terms = {
    ...key,
    campaignId,
    currency: "USD",
    lifetimeBudgetMinor: "9007199254740993",
  };
  const name = "Studio " + "A".repeat(101);
  const draft = {
    grantId,
    accountId: account.id,
    name,
    currency: terms.currency,
    lifetimeBudgetMinor: terms.lifetimeBudgetMinor,
    objective: "OUTCOME_TRAFFIC",
    categories: ["HOUSING"],
    categoryCountries: ["CA", "US"],
  };
  const review = { ...key, campaignId, draft, timeZone: "UTC" };
  const origin = fixtureOrigin + apiPath;
  await page.route(origin + "linked", (route) =>
    route.fulfill({
      json: {
        accounts: [
          {
            ...account,
            grantId,
            access: "connected",
            mode: "manage",
            expiresAt: "2027-01-01T00:00:00Z",
          },
        ],
        nextCursor: null,
      },
    })
  );
  await page.route(origin + "campaigns/history", (route) =>
    route.fulfill({
      json: {
        items: [
          {
            name,
            currency: terms.currency,
            lifetimeBudgetMinor: terms.lifetimeBudgetMinor,
            requestedAt: "2026-12-13T04:30:00Z",
            state: {
              ...key,
              campaignId,
              phase: "paused",
              confirmedAt: "2026-12-13T04:31:00Z",
            },
          },
        ],
        nextCursor: null,
      },
    })
  );
  const budget = origin + "campaigns/budget/";
  let approvalTime = "2026-12-13T04:32:00Z";
  await page.clock.setFixedTime(new Date(approvalTime));
  let reads = 0;
  let writes = 0;
  let approvalId = "";
  await page.route(budget + "review", (route) => {
    expect(route.request().postDataJSON()).toEqual(key);
    reads++;
    const latest = approvalId
      ? {
          ...terms,
          approvalId,
          approvedAt: approvalTime,
          expiresAt: new Date(Date.parse(approvalTime) + 900_000).toISOString(),
          approvedBy: "owner",
          revokedAt: null,
          revokedBy: null,
          status: "approved",
        }
      : null;
    return route.fulfill({
      json: {
        ...review,
        ...(reads === 1 ? { campaignId: "999" } : {}),
        latest,
      },
    });
  });
  await page.route(budget + "approve", (route) => {
    const payload = route.request().postDataJSON();
    expect(payload.approvalId).not.toBe(approvalId);
    approvalId = payload.approvalId;
    expect(payload).toEqual({
      ...terms,
      approvalId: expect.any(String),
      action: "APPROVE_BUDGET",
    });
    writes++;
    if (writes === 2) {
      return route.fulfill({
        json: {
          ...terms,
          approvalId,
          approvedAt: approvalTime,
          expiresAt: new Date(Date.parse(approvalTime) + 900_000).toISOString(),
          approvedBy: "owner",
          revokedAt: null,
          revokedBy: null,
          status: "approved",
        },
      });
    }
    return route.fulfill({ status: 503, json: {} });
  });
  await page.route(budget + "revoke", (route) => {
    expect(route.request().postDataJSON()).toEqual({
      ...key,
      approvalId,
      action: "REVOKE_BUDGET",
    });
    return route.fulfill({
      json: {
        ...terms,
        approvalId,
        approvedAt: approvalTime,
        expiresAt: new Date(Date.parse(approvalTime) + 900_000).toISOString(),
        approvedBy: "owner",
        revokedAt: new Date().toISOString(),
        revokedBy: "owner",
        status: "revoked",
      },
    });
  });
  await page.goto("/__meta");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("Review saved accounts").click();
  await button("Campaign history").click();
  const open = button("Review budget");
  const approve = button("Approve lifetime budget");
  await open.click();
  await expect(page.getByRole("alert")).toContainText(
    "Review the budget again"
  );
  await expect(approve).toHaveCount(0);
  await open.focus();
  await open.press("Enter");
  await expect(approve).toBeVisible();
  await expect(
    page.getByText("9007199254740993 USD minor units", { exact: false }).first()
  ).toBeVisible();
  await expect(page.getByText("doesn’t activate")).toBeVisible();
  expect((await approve.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth
    )
  ).toBe(true);
  if (process.env.DELULU_BUDGET_SCREENSHOT) {
    await page.screenshot({
      path:
        process.env.DELULU_BUDGET_SCREENSHOT +
        "-" +
        testInfo.project.name +
        ".png",
      fullPage: true,
    });
  }
  await approve.click();
  await expect(page.getByRole("alert")).toContainText(
    "Review the budget again"
  );
  await expect(approve).toHaveCount(0);
  await open.click();
  await expect(page.getByText("Approved until")).toBeVisible();
  await expect(approve).toHaveCount(0);
  approvalTime = "2026-12-13T04:47:00Z";
  await page.clock.setFixedTime(new Date(approvalTime));
  await page.evaluate(() => window.dispatchEvent(new Event("pageshow")));
  await expect(page.getByText("Approval expired.")).toBeVisible();
  await approve.focus();
  await expect(approve).toBeFocused();
  if (process.env.DELULU_BUDGET_SCREENSHOT) {
    await page.screenshot({
      path:
        process.env.DELULU_BUDGET_SCREENSHOT +
        "-expired-" +
        testInfo.project.name +
        ".png",
      fullPage: true,
    });
  }
  await expect(button("Revoke approval")).toHaveCount(0);
  await expect(approve).toBeVisible();
  expect(writes).toBe(1);
  await approve.click();
  await button("Revoke approval").click();
  await expect(page.getByText("Approval revoked.")).toBeVisible();
  await expect(approve).toBeVisible();
  const history = button("Approval history");
  let pages = 0;
  await page.route(budget + "audit", (route) => {
    const request = route.request().postDataJSON();
    pages++;
    expect(request).toEqual(pages === 3 ? { ...key, after: approvalId } : key);
    const entry = {
      ...terms,
      approvalId,
      status: "revoked",
      approvedBy: "owner",
      approvedAt: "2026-12-13T05:00:00Z",
      expiresAt: "2026-12-13T05:15:00Z",
      revokedBy: "reviewer",
      revokedAt: "2026-12-13T05:01:00Z",
    };
    const older = {
      ...entry,
      approvalId: attemptId,
      status: "expired",
      approvedAt: "2026-12-13T04:32:00Z",
      expiresAt: "2026-12-13T04:47:00Z",
      revokedBy: null,
      revokedAt: null,
    };
    const row =
      pages === 1 ? { ...entry, currency: "EUR" } : pages === 2 ? entry : older;
    return route.fulfill({
      json: {
        ...key,
        campaignId,
        entries: [row],
        nextCursor: pages === 2 ? approvalId : null,
      },
    });
  });
  await history.click();
  await expect(page.getByRole("alert")).toContainText("approval history");
  await expect(page.getByText("Revoked by reviewer")).toHaveCount(0);
  await history.click();
  await expect(page.getByText("Revoked by reviewer")).toBeVisible();
  await button("Older approvals").click();
  await expect(page.getByText("minor units · expired")).toBeVisible();
  await expect(button("Older approvals")).toHaveCount(0);
  await button("Hide history").click();
  await expect(page.getByText("minor units · expired")).toHaveCount(0);
  expect(writes).toBe(2);
});

test("rejects a completed receipt before any selection and keeps the attempt recoverable", async ({
  page,
}) => {
  const { calls } = await setup(page);
  await page.goto("/__meta");
  await page.getByRole("button", { name: "Continue with Meta" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await page.route(
    fixtureOrigin + apiPath + "status",
    (route) =>
      route.fulfill({
        json: {
          phase: "completed",
          receipt: {
            completionId: crypto.randomUUID(),
            accountIds: ["act_42"],
          },
        },
      }),
    { times: 1 }
  );
  await page.reload();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.getByText("Account selection saved.")).toHaveCount(0);
  expect(await page.evaluate(() => JSON.stringify(sessionStorage))).toContain(
    proof
  );
  await page.getByRole("button", { name: "Check status" }).click();
  await expect(
    page.getByRole("button", { name: "Load more accounts" })
  ).toBeVisible();
  expect(calls).toEqual(["start", "callback", "status", "resume", "accounts"]);
});
