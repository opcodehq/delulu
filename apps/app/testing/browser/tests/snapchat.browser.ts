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
  const caption = page.getByRole("textbox", { name: "Caption" });
  const description = "🌱".repeat(160);
  await caption.fill(description);
  await expect(caption).toHaveValue(description);
  await expect(page.getByText("160 / 160", { exact: true })).toBeVisible();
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
  await locale.fill("fr-ca");
  await expect(locale).toHaveAttribute("aria-invalid", "true");
  await expect(locale).toBeFocused();
  const touch = await page.evaluate(
    () => matchMedia("(max-width: 767px), (pointer: coarse)").matches
  );
  await expect(locale).toHaveCSS("min-height", touch ? "44px" : "32px");
  await expect
    .poll(async () => (await locale.boundingBox())?.height)
    .toBeGreaterThanOrEqual(touch ? 44 : 32);
  const alert = page.getByRole("alert").filter({ hasText: "fr_CA" });
  await expect(alert).toBeVisible();
  const foreground = await locale.evaluate(
    (node) => getComputedStyle(node.parentElement!).color
  );
  await expect(alert).toHaveCSS("color", foreground);
  await page.screenshot({
    path: test.info().outputPath("spotlight-locale.png"),
  });
  await locale.fill("es_MX");
  await expect(locale).toHaveAttribute("aria-invalid", "false");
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
