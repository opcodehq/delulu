import { expect, test } from "@playwright/test";
import { guardFixtureRequests } from "./fixture-guards";

guardFixtureRequests();
for (const [choice, scope] of [
  ["Reconnect for publishing and insights", "publishing"],
  ["Reconnect with comment and message automations", "automation"],
] as const) {
  test(choice, async ({ page }) => {
    await page.goto("/socials?accounts");
    await page
      .getByRole("button", { name: "Account actions for Instagram" })
      .click();
    await page.getByRole("menuitem", { name: choice }).click();
    await expect(page).toHaveURL((url) => url.hash === `#${scope}`);
  });
}
