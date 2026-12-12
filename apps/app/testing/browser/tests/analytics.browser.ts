import { expect, test } from "@playwright/test";
import { guardFixtureRequests } from "./fixture-guards";

guardFixtureRequests();
test("account activity keeps reported zeros and gaps through weekly grouping", async ({
  page,
}) => {
  await page.goto("/__charts");
  await page.getByText("View engagement data").click();
  const rows = page.locator('[data-slot="chart-data"] tbody tr');
  await expect(rows).toHaveCount(30);
  await expect(
    rows.first().getByRole("cell", { name: "0", exact: true })
  ).toBeVisible();
  await expect(rows.nth(8)).toContainText("—");
  await page.getByRole("tab", { name: "Weekly" }).click();
  await expect(rows).toHaveCount(5);
  await expect(
    page.getByRole("columnheader", { name: "Average daily reach" })
  ).toBeVisible();
  await expect(rows.first().getByRole("cell").nth(2)).toHaveText("64");
  await expect(rows.nth(1).getByRole("cell").nth(2)).toHaveText("—");
  await expect(rows.last().getByRole("cell").nth(2)).toHaveText("268");
});
