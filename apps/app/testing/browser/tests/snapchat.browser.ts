import { expect, test } from "@playwright/test";
import { guardFixtureRequests } from "./fixture-guards";

guardFixtureRequests();

test("Spotlight locale changes stay on the draft", async ({ page }) => {
  await page.addInitScript(() => {
    window.fixtureConfig = {
      revisionPost: "scheduled",
      snapchatPost: true,
      connections: true,
    };
  });
  await page.goto("/post/post_fixture0001");
  await expect(page.getByRole("textbox", { name: "Caption" })).toHaveValue(
    "New draft caption"
  );
  const options = page.getByRole("button", {
    name: "swaraj options",
    exact: true,
  });
  if (!(await options.isVisible())) {
    await page
      .getByRole("button", { name: "Open post settings", exact: true })
      .click();
  }
  await options.click();
  const locale = page.getByLabel("Spotlight locale");
  await expect(locale).toHaveValue("fr_CA");
  await locale.fill("es_MX");
  await page
    .getByRole("dialog", { name: "swaraj Settings", exact: true })
    .getByRole("button", { name: "Close", exact: true })
    .click();
  const settingsSheet = page.getByRole("dialog", {
    name: "Post settings",
    exact: true,
  });
  if (await settingsSheet.isVisible()) {
    await settingsSheet
      .getByRole("button", { name: "Close", exact: true })
      .click();
  }
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() => window.fixtureConfig?.revisionWrites?.length ?? 0)
    )
    .toBe(1);
  expect(
    (await page.evaluate(() => window.fixtureConfig?.revisionWrites))?.[0]
  ).toMatchObject({
    intent: "draft",
    replaceSelectedRevision: false,
    targets: [
      {
        settings: {
          platform: "SNAPCHAT",
          values: { locale: "es_MX" },
        },
      },
    ],
  });
});
