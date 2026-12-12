import { expect, type Page, test } from "@playwright/test";
import { guardFixtureRequests } from "./fixture-guards";

guardFixtureRequests();

async function postSettings(page: Page) {
  const open = page.getByRole("button", { name: "Open post settings" });
  if (await open.isVisible()) {
    await open.click();
    return page.getByRole("dialog", { name: "Post settings" });
  }
  return page.getByRole("complementary", { name: "Post settings" });
}

for (const value of ["1791018900000suffix", "99999999999999999999"]) {
  test(`an invalid calendar time ${value} cannot initialize the draft schedule`, async ({
    page,
  }) => {
    await page.goto(`/post?scheduledAt=${value}`);
    await expect(
      page.getByRole("heading", { name: "New post", exact: true })
    ).toBeVisible();
    const settings = await postSettings(page);
    await expect(
      settings.getByRole("radio", { name: "Post now" })
    ).toBeChecked();
    await expect(
      settings.getByPlaceholder("Pick a date and time...")
    ).toHaveCount(0);
  });
}

// The calendar cell is local wall time. The URL carries the corresponding UTC instant.
for (const [timezoneId, scheduledAt] of [
  ["UTC", Date.UTC(2026, 9, 3, 9, 15)],
  ["Asia/Kolkata", Date.UTC(2026, 9, 3, 3, 45)],
] as const) {
  test.describe(timezoneId, () => {
    test.use({ timezoneId });

    test("a quarter-hour calendar cell preserves its creation time when opening the composer", async ({
      page,
    }) => {
      await page.addInitScript(() => {
        window.fixtureConfig = { latency: 10 };
      });
      await page.goto("/calendar");
      await expect(
        page.getByRole("heading", { name: "Calendar", exact: true })
      ).toBeVisible();
      const cell = page
        .locator(".group\\/cell")
        .filter({
          has: page.getByText("Create post at 9:15 AM", { exact: true }),
        })
        .last();
      await cell.scrollIntoViewIfNeeded();
      await cell.hover();
      await expect(
        cell.getByText("Create post at 9:15 AM", { exact: true })
      ).toBeVisible();
      await cell.click();
      await expect(page).toHaveURL(`/post?scheduledAt=${scheduledAt}`);
      await expect(
        page.getByRole("heading", { name: "Channels", exact: true })
      ).toBeVisible();
      const settings = await postSettings(page);
      await expect(
        settings.getByRole("radio", { name: "Schedule" })
      ).toBeChecked();
      await expect(
        settings.getByText("Goes out Saturday, Oct 3 at 9:15 AM", {
          exact: true,
        })
      ).toBeVisible();
      await settings.getByRole("radio", { name: "Post now" }).click();
      await expect(
        settings.getByRole("radio", { name: "Post now" })
      ).toBeChecked();
    });

    test("calendar scheduling survives a text handoff and manual changes survive editor rerenders", async ({
      page,
    }) => {
      await page.goto(
        `/post?scheduledAt=${scheduledAt}&text=Calendar%20handoff`
      );
      const content = page.getByRole("textbox", { name: "Post content" });
      await expect(content).toHaveValue("Calendar handoff");
      let settings = await postSettings(page);
      await expect(
        settings.getByRole("radio", { name: "Schedule" })
      ).toBeChecked();
      await expect(
        settings.getByText("Goes out Saturday, Oct 3 at 9:15 AM", {
          exact: true,
        })
      ).toBeVisible();
      await settings.getByRole("radio", { name: "Post now" }).click();
      const dialog = page.getByRole("dialog", { name: "Post settings" });
      if (await dialog.isVisible()) {
        await dialog
          .getByRole("button", { name: "Close", exact: true })
          .click();
      }
      await content.fill("Edited after the calendar handoff");
      settings = await postSettings(page);
      await expect(
        settings.getByRole("radio", { name: "Post now" })
      ).toBeChecked();
    });
  });
}
