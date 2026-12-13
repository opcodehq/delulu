import { expect, type Page, test } from "@playwright/test";
import { guardFixtureRequests } from "./fixture-guards";

guardFixtureRequests();

const destination = "https://login.studio.test/connection/" + "a".repeat(64);
const setup = (page: Page, completion?: string) =>
  page.addInitScript(
    ({ brandReturn, completion }) => {
      window.fixtureConfig = {
        destinationBrand: {
          brand: {
            id: "north",
            publicSlug: "brand-" + "a".repeat(24),
            revision: 2,
            displayName: "North Studio",
            accentColor: "#153075",
            logoUrl: null,
            darkLogoUrl: null,
            privacyUrl: null,
            termsUrl: null,
            supportUrl: null,
          },
          brandReturn,
          completion,
        },
      };
    },
    { brandReturn: destination, completion }
  );

test("uses the verified brand for all selectors and returns without OAuth or account details", async ({
  page,
}) => {
  await setup(page);
  for (const path of [
    "linkedin-account-select",
    "google-business-location-select",
    "facebook-page-select",
  ]) {
    await page.goto("/" + path + "?selection=test&state=signed");
    await expect(page.getByRole("img", { name: "North Studio" })).toBeVisible();
    await expect(page.getByRole("radio", { checked: true })).toHaveCount(1);
  }
  const button = page.getByRole("button", { name: "Connect destination" });
  await page
    .getByRole("radio", { name: "Bakery Can publish and analyze" })
    .click();
  await button.focus();
  await expect(button).toBeFocused();
  expect((await button.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await page.screenshot({
    path: test.info().outputPath("picker.png"),
    scale: "css",
  });
  await page.route("https://login.studio.test/**", (route) =>
    route.fulfill({ status: 204 })
  );
  const request = page.waitForRequest((req) =>
    req.url().startsWith("https://login.studio.test/")
  );
  await button.press("Enter");
  const outgoing = await request;
  expect(outgoing.url()).toBe(destination);
  expect(outgoing.headers().referer).toBeUndefined();
});

test("a changed return after saving never sends the browser to another brand", async ({
  page,
}) => {
  await setup(page, destination.replace("login.studio", "other.studio"));
  await page.goto("/facebook-page-select?selection=test&state=signed");
  await page
    .getByRole("radio", { name: "Bakery Can publish and analyze" })
    .click();
  const button = page.getByRole("button", { name: "Connect destination" });
  await button.click();
  await expect(page.getByRole("alert")).toContainText(
    "Check Connected Accounts"
  );
  await expect(button).toBeDisabled();
  expect(new URL(page.url()).pathname).toBe("/facebook-page-select");
});
