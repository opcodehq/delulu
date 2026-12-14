import { expect, test } from "@playwright/test";
import { fixtureOrigin } from "../fixture-origin";
import { guardFixtureRequests } from "./fixture-guards";

guardFixtureRequests();
const api = fixtureOrigin + "/v1/workspaces/workspace_a/advertising/";
const grantId = "28a94236-04b1-4109-89bf-ab7bd9656d3f";
const eventId = "c4e6943d-c1dc-43a0-aabb-a07df1affddb";
const submittedAt = "2026-12-12T11:20:00Z";
const saved = { name: "North Studio", currency: "USD", timeZone: "UTC" };
const link = { grantId, access: "connected" };
const pixel = {
  accountId: "act_42",
  grantId,
  pixelId: "123",
  pixelRevision: "dcd56212-45d2-4e03-938a-44aef746bf48",
};

test("reviews Google conversion delivery by action and rejects mismatched status without resending", async ({
  page,
}) => {
  const base = api + "google/";
  const account = {
    ...saved,
    customerId: "22",
    loginCustomerId: null,
    testAccount: true,
    status: "ENABLED",
    manager: false,
  };
  const selection = { customerId: "22", grantId, actionId: "54" };
  const row = {
    ...selection,
    eventId,
    submittedAt,
    validatedAt: submittedAt,
    attempts: 1,
    phase: "accepted",
    warnings: false,
    errors: [],
  };
  await page.route(base + "linked", (route) =>
    route.fulfill({
      json: {
        accounts: [{ ...account, ...link, refreshExpiresAt: null }],
        nextCursor: null,
      },
    })
  );
  await page.route(base + "conversion-actions", (route) =>
    route.fulfill({
      json: {
        account,
        fetchedAt: Date.now(),
        nextCursor: null,
        conversionActions: [
          {
            id: "54",
            ownerCustomerId: "22",
            name: "Order",
            type: "UPLOAD_CLICKS",
            category: "PURCHASE",
            status: "ENABLED",
            primaryForGoal: true,
            countingType: null,
            attributionModel: null,
            clickThroughLookbackWindowDays: null,
            viewThroughLookbackWindowDays: null,
          },
        ],
      },
    })
  );
  let reads = 0;
  await page.route(base + "conversions/history", (route) => {
    expect(route.request().postDataJSON()).toEqual(selection);
    reads++;
    return route.fulfill({
      json: {
        events:
          reads === 1
            ? [{ ...row, actionId: "55" }]
            : reads === 2
              ? [row, row]
              : [row],
        nextCursor: null,
      },
    });
  });
  let checks = 0;
  await page.route(base + "conversions/status", (route) => {
    expect(route.request().postDataJSON()).toEqual({ ...selection, eventId });
    checks++;
    return route.fulfill({
      json:
        checks === 1
          ? { ...row, eventId: grantId }
          : {
              ...row,
              phase: "partial",
              warnings: true,
              errors: ["invalid_click", "duplicate"],
            },
    });
  });
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await page.goto("/__google-ads");
  await button("Review saved accounts").click();
  await button("View report").click();
  await page.getByRole("combobox", { name: "Report level" }).click();
  await page.getByRole("option", { name: "Conversion actions" }).click();
  await button("Load conversion actions").click();
  for (const reason of ["wrong action", "duplicate event"]) {
    await button("View delivery history").click();
    await expect(page.getByRole("alert"), reason).toContainText(
      "Couldn’t verify delivery"
    );
    await expect(page.getByText(eventId)).toHaveCount(0);
  }
  await button("View delivery history").click();
  await expect(page.getByText(eventId)).toBeVisible();
  await button("Check delivery").click();
  await expect(page.getByRole("alert")).toContainText(
    "Couldn’t verify delivery"
  );
  await expect(page.getByText(eventId)).toHaveCount(0);
  await button("View delivery history").click();
  await button("Check delivery").click();
  for (const message of [
    "Partially processed",
    "Invalid click identifier",
    "Duplicate event",
    "Google reported warnings",
  ]) {
    await expect(page.getByText(message, { exact: true })).toBeVisible();
  }
  await button("Close report").click();
  await expect(page.getByText(eventId)).toHaveCount(0);
  expect(checks).toBe(2);
});

test("isolates Meta conversion delivery by pixel revision and recovers a lost removal response", async ({
  page,
}) => {
  const base = api + "meta/";
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const event = {
    ...pixel,
    eventId,
    submittedAt,
    attempts: 1,
    phase: "uncertain",
    eventName: "Purchase",
    test: true,
  };
  await page.route(base + "linked", (route) =>
    route.fulfill({
      json: {
        accounts: [
          {
            ...saved,
            ...link,
            id: pixel.accountId,
            status: 1,
            mode: "manage",
            expiresAt: "2027-01-01T00:00:00Z",
          },
        ],
        nextCursor: null,
      },
    })
  );
  let removals = 0;
  await page.route(base + "pixels/status", (route) => {
    expect(route.request().postDataJSON()).toEqual({
      accountId: pixel.accountId,
      grantId,
    });
    return route.fulfill({ json: removals ? null : pixel });
  });
  let reads = 0;
  await page.route(base + "conversions/history", (route) => {
    reads++;
    expect(route.request().postDataJSON()).toEqual(
      reads === 3 ? { ...pixel, cursor: "older" } : pixel
    );
    return route.fulfill({
      json: {
        events:
          reads === 1
            ? [{ ...event, pixelRevision: grantId }]
            : reads === 3
              ? []
              : [event],
        nextCursor: reads === 2 ? "older" : null,
      },
    });
  });
  await page.route(base + "conversions/status", (route) => {
    expect(route.request().postDataJSON()).toEqual({ ...pixel, eventId });
    return route.fulfill({ json: { ...event, phase: "accepted" } });
  });
  await page.route(base + "pixels/revoke", (route) => {
    expect(route.request().postDataJSON()).toEqual(pixel);
    removals++;
    return route.abort();
  });
  await page.goto("/__meta");
  await button("Review saved accounts").click();
  await button("Review connected pixel").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Pixel 123", { exact: true })).toBeVisible();
  await button("View delivery history").click();
  await expect(page.getByRole("alert")).toContainText(
    "Couldn’t verify delivery"
  );
  await expect(page.getByText(eventId)).toHaveCount(0);
  await button("View delivery history").click();
  await expect(page.getByText("Test event · Purchase")).toBeVisible();
  await expect(page.getByText("Do not resend")).toBeVisible();
  expect(
    (await button("Check delivery").boundingBox())?.height
  ).toBeGreaterThanOrEqual(44);
  await button("Check delivery").click();
  await expect(page.getByText("Accepted", { exact: true })).toBeVisible();
  await button("Older events").click();
  await expect(
    page.getByText("No delivery events on this page.")
  ).toBeVisible();
  await button("Disconnect pixel").click();
  await button("Keep pixel").click();
  expect(removals).toBe(0);
  await button("Disconnect pixel").click();
  await button("Confirm pixel disconnect").click();
  await expect(page.getByRole("alert")).toContainText("Couldn’t confirm");
  await expect(button("Disconnect pixel")).toHaveCount(0);
  await button("Review connected pixel").click();
  await expect(page.getByText("No pixel connected.")).toBeVisible();
  expect(removals).toBe(1);
});

test("clears Meta pixel controls on account refresh and excludes reporting and expired grants", async ({
  page,
}) => {
  const base = api + "meta/";
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const account = {
    ...saved,
    ...link,
    id: pixel.accountId,
    status: 1,
    mode: "manage",
    expiresAt: "2027-01-01T00:00:00Z",
  };
  let refresh = 0;
  await page.route(base + "linked", (route) => {
    refresh++;
    return route.fulfill({
      json: {
        accounts:
          refresh === 1
            ? [account]
            : [
                { ...account, mode: "report", name: "Reporting only account" },
                {
                  ...account,
                  id: "act_43",
                  access: "expired",
                  name: "Expired account",
                },
              ],
        nextCursor: null,
      },
    });
  });
  let reads = 0;
  await page.route(base + "pixels/status", (route) => {
    reads++;
    return route.fulfill({
      json: reads === 1 ? { ...pixel, grantId: eventId } : pixel,
    });
  });
  await page.goto("/__meta");
  await button("Review saved accounts").click();
  await button("Review connected pixel").click();
  await expect(page.getByRole("alert")).toContainText(
    "pixel connection changed"
  );
  await expect(button("Disconnect pixel")).toHaveCount(0);
  await button("Review connected pixel").click();
  await button("Disconnect pixel").click();
  await expect(button("Confirm pixel disconnect")).toBeVisible();
  await button("Refresh accounts").click();
  await expect(page.getByText("Reporting only account · act_42")).toBeVisible();
  await expect(page.getByText("Expired account · act_43")).toBeVisible();
  await expect(button("Confirm pixel disconnect")).toHaveCount(0);
  await expect(button("Review connected pixel")).toHaveCount(0);
  expect(reads).toBe(2);
});
