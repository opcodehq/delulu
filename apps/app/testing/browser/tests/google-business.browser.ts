import { expect, test } from "@playwright/test";
import { guardFixtureRequests } from "./fixture-guards";

guardFixtureRequests();

test("selects a verified business location and disables an unverified location", async ({
  page,
}) => {
  await page.goto(
    "/google-business-location-select?selection=test&state=signed"
  );
  await expect(
    page.getByRole("heading", {
      name: "Which location do you want to post to?",
    })
  ).toBeVisible();
  await expect(
    page.getByRole("radio", { name: "Main Bakery 1 Main St" })
  ).toBeChecked();
  await expect(
    page.getByRole("radio", { name: "Pending Cafe Not verified" })
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Connect destination" })
  ).toBeEnabled();
});

test("explains when no location is eligible to publish", async ({ page }) => {
  await page.addInitScript(() => {
    window.fixtureConfig = {
      googleBusinessTargets: [
        { id: "locations/pending", title: "Pending Cafe", eligible: false },
      ],
    };
  });
  await page.goto(
    "/google-business-location-select?selection=test&state=signed"
  );
  await expect(
    page.getByText("None of these locations can publish yet.", { exact: false })
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Connect destination" })
  ).toBeDisabled();
});
