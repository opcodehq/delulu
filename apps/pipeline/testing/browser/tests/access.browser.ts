// biome-ignore-all lint/performance/useTopLevelRegex: patterns read best beside the assertion
import type { Page } from "@playwright/test";
import { elsewhere, studio } from "../../../test/fake-session.ts";
import { expect, test } from "./support.ts";

const arriveAs = (page: Page, person: string) =>
  page.addInitScript((value) => {
    // Only the first load, so signing in and out afterwards still works.
    if (!sessionStorage.getItem("arrived")) {
      sessionStorage.setItem("arrived", "yes");
      localStorage.setItem("fixture:person", value);
    }
  }, person);

test("signs in with Delulu and out again", async ({ page, owner }) => {
  await owner.add({ title: "Behind the door" });
  await arriveAs(page, "nobody");
  await page.goto("/content?search=Behind");
  await expect(page.getByText("Behind the door")).toBeHidden();
  await page.getByRole("button", { name: "Sign in as Maya" }).click();
  await expect(page.getByText("Behind the door").first()).toBeVisible();

  await page.getByRole("button", { name: "Workspace: Studio" }).click();
  await expect(page.getByText("maya@delulu.test")).toBeVisible();
  await page.getByRole("menuitem", { name: "Sign out of Delulu" }).click();
  await expect(
    page.getByRole("button", { name: "Sign in as Maya" })
  ).toBeVisible();
});

test("keeps each workspace's content apart", async ({ page, owner }) => {
  const { id } = await owner.add({ title: "Studio only" });
  await page.goto("/content");
  await expect(page.getByText("Studio only").first()).toBeVisible();
  await page.getByRole("button", { name: "Workspace: Studio" }).click();
  await page.getByRole("menuitemradio", { name: "Side project" }).click();
  await expect(
    page.getByRole("button", { name: "Workspace: Side project" })
  ).toBeVisible();
  await expect(page.getByText("Studio only")).toBeHidden();

  // An editor there cannot create agent tokens.
  await page.goto("/settings");
  await expect(page.getByText("Only owners and admins")).toBeVisible();
  await expect(page.getByLabel("Agent name")).toBeHidden();

  // A link an agent shares opens in its own workspace.
  await page.goto(`/content/${id}?workspace=${studio}`);
  await expect(page.getByLabel("Title")).toHaveValue("Studio only");
  await expect(page).toHaveURL(`/content/${id}`);
  await expect(
    page.getByRole("button", { name: "Workspace: Studio" })
  ).toBeVisible();
});

test("says so when Pipeline is not open to someone", async ({ page }) => {
  await arriveAs(page, "noor");
  await page.goto("/");
  await expect(page.getByText("Pipeline is not open to you yet")).toBeVisible();
  await expect(page.getByText("noor@delulu.test")).toBeVisible();
  await expect(page.getByText(elsewhere)).toBeVisible();
  await page.getByRole("button", { name: "Copy ID for Elsewhere" }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    elsewhere
  );
  await page.getByRole("button", { name: "Use another account" }).click();
  await expect(
    page.getByRole("button", { name: "Sign in as Maya" })
  ).toBeVisible();
});

test("does not offer IDs to someone without a workspace", async ({ page }) => {
  await arriveAs(page, "noor");
  await page.route("**/api/session", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: { ...(await response.json()), workspaces: [] },
    });
  });
  await page.goto("/");
  await expect(page.getByText("not in a Delulu workspace")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Copy ID/ })).toHaveCount(0);
});

test("gives an agent its setup", async ({ page, owner }) => {
  await owner.add({ title: "Seed" });
  await page.goto("/settings");
  await page.getByLabel("Agent name").fill("Setup bot");
  await page.getByRole("button", { name: "Create token" }).click();
  await expect(page.getByText('"mcpServers"')).toBeVisible();
});

test("keeps an unsaved draft from the next person", async ({ page, owner }) => {
  const { id } = await owner.add({ title: "Shared", script: "Saved line" });
  const writes: string[] = [];
  await page.route(`**/api/content/${id}`, (route) => {
    if (route.request().method() !== "PATCH") {
      return route.fallback();
    }
    const [, payload = ""] = (
      route.request().headers().authorization ?? ""
    ).split(".");
    writes.push(JSON.parse(atob(payload)).sub);
    return route.abort();
  });
  await page.goto(`/content/${id}`);
  const script = page.getByRole("textbox", { name: "Script", exact: true });
  await script.click();
  await page.keyboard.type("Maya's secret. ");
  await expect(page.getByRole("status")).toContainText("Not saved yet");
  await page.evaluate(() =>
    (window as unknown as { fixtureBecome(who: string): void }).fixtureBecome(
      "theo"
    )
  );
  await expect(
    page.getByRole("status").filter({ hasText: "Saved" })
  ).toBeVisible();
  await expect(script).toContainText("Saved line");
  await expect(script).not.toContainText("secret");
  await page.getByRole("button", { name: /^Workspace/ }).click();
  await expect(page.getByText("theo@delulu.test")).toBeVisible();
  // Long enough for the first two retries, had they survived.
  await page.waitForTimeout(3000);
  expect(new Set(writes)).toEqual(new Set(["maya"]));
});
