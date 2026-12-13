import { expect, test } from "@playwright/test";
import { guardFixtureRequests } from "./fixture-guards";

guardFixtureRequests();

test("Facebook Page selection distinguishes tasks and returns the chosen Page to onboarding", async ({
  page,
}) => {
  await page.goto("/facebook-page-select?selection=test&state=signed");
  await expect(
    page.getByRole("radio", { name: "Read only Publishing unavailable" })
  ).toBeDisabled();
  await expect(
    page.getByRole("radio", { name: "Cafe Publishing only" })
  ).toBeChecked();
  await page
    .getByRole("radio", { name: "Bakery Can publish and analyze" })
    .click();
  await page.getByRole("button", { name: "Connect destination" }).click();
  await page.waitForURL(
    "/onboarding?step=connect&provider=facebook&success=true#username=Bakery&profileId=103",
    { waitUntil: "load" }
  );
  await page.waitForFunction(() =>
    Array.isArray(Reflect.get(window, "fixtureRequests"))
  );
});
test("Facebook Page selection rejects incomplete attempts", async ({
  page,
}) => {
  await page.goto("/facebook-page-select?selection=test");
  await expect(page.getByRole("alert")).toContainText("invalid");
  await expect(
    page.getByRole("button", { name: "Connect destination" })
  ).toBeDisabled();
});
