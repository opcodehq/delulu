import { expect, type Page, test } from "@playwright/test";
import { fixtureOrigin } from "../fixture-origin";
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

async function setup(
  page: Page,
  mode: "recover" | "direct" | "denied" | "badLink" | "wrongReceipt" = "recover"
) {
  const calls: string[] = [];
  const target = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  target.search = new URLSearchParams({
    state,
    client_id: "test",
    scope: "https://www.googleapis.com/auth/adwords",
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
      case "report":
        expect(body).toMatchObject({
          customerId: "22",
          grantId,
          level: "adGroup",
        });
        expect(body).not.toHaveProperty("loginCustomerId");
        return request.fulfill({
          json: {
            account,
            level: body.level,
            since: body.since,
            until: body.until,
            fetchedAt: Date.now(),
            nextCursor: null,
            rows: [
              {
                campaignId: "1",
                campaignName: null,
                adGroupId: "2",
                adGroupName: "Autumn",
                adId: null,
                adName: null,
                adType: null,
                costMicros: "0",
                spend: "0.000000",
                clicks: "0",
                impressions: null,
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
  await page.getByRole("option", { name: "Ad group" }).click();
  await button("Run report").click();
  await expect(page.getByText("USD 0.000000")).toBeVisible();
  await expect(page.getByText("Unavailable", { exact: true })).toBeVisible();
  await page.getByRole("combobox", { name: "Report level" }).click();
  await page.getByRole("option", { name: "Creative library" }).click();
  await button("Load creatives").click();
  await expect(page.getByText("Cover · 99")).toBeVisible();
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
