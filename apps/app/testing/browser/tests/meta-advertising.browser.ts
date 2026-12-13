import { expect, type Page, test } from "@playwright/test";
import { fixtureOrigin } from "../fixture-origin";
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
async function setup(page: Page, response = "code=one-use") {
  const calls: string[] = [];
  const commands: unknown[] = [];
  const dialog = new URL("https://www.facebook.com/v25.0/dialog/oauth");
  dialog.search = new URLSearchParams({
    state,
    scope: "ads_read",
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
        return route.fulfill({ json: { phase: "selecting" } });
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
