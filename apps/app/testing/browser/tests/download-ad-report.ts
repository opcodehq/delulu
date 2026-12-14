import { readFile } from "node:fs/promises";
import { expect, type Locator, test } from "@playwright/test";

export async function downloadAdReport(
  report: Locator,
  name = "Export 1 row (CSV)"
) {
  const exportButton = report.getByRole("button", {
    name,
    exact: true,
  });
  await exportButton.focus();
  await expect(exportButton).toBeFocused();
  expect((await exportButton.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await report.screenshot({ path: test.info().outputPath("report.png") });
  const download = report.page().waitForEvent("download");
  await exportButton.press("Enter");
  return readFile(await (await download).path(), "utf8");
}
