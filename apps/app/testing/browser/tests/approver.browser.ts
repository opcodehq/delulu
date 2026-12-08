import { expect, test } from "@playwright/test";
import { fixtureOrigin } from "../fixture-origin";
import { guardFixtureRequests } from "./fixture-guards";

guardFixtureRequests();

test("an approver sees publishing navigation without authoring or financial actions", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.fixtureConfig = {
      team: { role: "approver", publicShareLinks: false },
    };
  });
  await page.goto("/posts");
  await expect(
    page.getByRole("heading", { name: "Posts", exact: true })
  ).toBeVisible();
  await expect(page.locator('a[href="/posts"]').first()).toBeAttached();
  await expect(page.locator('a[href="/calendar"]').first()).toBeAttached();
  for (const href of [
    "/billing",
    "/analytics",
    "/socials",
    "/automations",
    "/api-keys",
    "/agency",
    "/post",
  ]) {
    await expect(page.locator(`a[href="${href}"]`)).toHaveCount(0);
  }
  await expect(
    page.getByRole("button", { name: "Create post", exact: true })
  ).toHaveCount(0);
  await page.goto("/calendar");
  await expect(
    page.getByRole("heading", { name: "Calendar", exact: true })
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Create post", exact: true })
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "New event", exact: true })
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Week", exact: true }).click();
  await page.getByRole("menuitem").filter({ hasText: "Month" }).click();
  await expect(
    page.getByRole("button", { name: "Month", exact: true })
  ).toBeVisible();
  await page.getByText("5", { exact: true }).first().click();
  await expect(page).toHaveURL(`${fixtureOrigin}/calendar`);
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("an approver can preview selected content without publication editing actions", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.fixtureConfig = {
      team: { role: "approver", publicShareLinks: false },
      revisionPost: "scheduled",
    };
  });
  await page.goto("/posts?status=scheduled");
  await page.getByText("Scheduled caption", { exact: true }).click();
  const preview = page.getByRole("dialog");
  await expect(preview).toBeVisible();
  await expect(preview).toContainText("Scheduled caption");
  for (const name of ["Edit", "Share", "Schedule", "Publish", "Delete"]) {
    await expect(
      preview.getByRole("button", { name, exact: true })
    ).toHaveCount(0);
    await expect(preview.getByRole("link", { name, exact: true })).toHaveCount(
      0
    );
  }
  await expect(
    preview.getByRole("button", { name: "Post actions", exact: true })
  ).toHaveCount(0);
});
