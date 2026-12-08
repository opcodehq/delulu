import { expect, test } from "@playwright/test";
import { guardFixtureRequests } from "./fixture-guards";

guardFixtureRequests();

test("agency cancellation includes every product, confirms the scoped account and can be undone", async ({
  page,
}) => {
  await page.goto("/agency/retention-preview/north");
  await page
    .getByRole("button", { name: "Cancel subscription", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("north customer workspace");
  await expect(dialog).toContainText("Articles");
  await expect(dialog).toContainText("CMS connections");
  await expect(dialog).toContainText("Workspace files");
  await page.screenshot({
    path: test.info().outputPath("account-retention-impact.png"),
    animations: "disabled",
  });
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByRole("radio", { name: "I am not using it enough" }).check();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page
    .getByRole("button", { name: "Continue without booking", exact: true })
    .click();
  const schedule = page.getByRole("button", {
    name: "Schedule cancellation",
    exact: true,
  });
  await expect(schedule).toBeDisabled();
  await page.getByPlaceholder("CANCEL AND DELETE").fill("CANCEL AND DELETE");
  await schedule.click();
  const keep = page.getByRole("button", {
    name: "Keep subscription",
    exact: true,
  });
  await expect(keep).toBeVisible();
  expect((await keep.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await keep.click();
  await expect(
    page.getByRole("button", { name: "Cancel subscription", exact: true })
  ).toBeVisible();
  const writes = await page.evaluate(
    () => window.fixtureConfig?.cancellationWrites
  );
  expect(writes?.map((item) => item.path)).toEqual([
    "/v1/agencies/north/billing/cancellation/start",
    "/v1/agencies/north/billing/cancellation/request-north/schedule",
    "/v1/agencies/north/billing/cancellation/request-north/reactivate",
  ]);
});

test("switching accounts closes the previous draft and isolates the impact", async ({
  page,
}) => {
  await page.goto("/agency/retention-preview/north");
  await page
    .getByRole("button", { name: "Cancel subscription", exact: true })
    .click();
  await page.evaluate(() => {
    history.pushState(null, "", "/agency/retention-preview/south");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page
    .getByRole("button", { name: "Cancel subscription", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toContainText(
    "south customer workspace"
  );
  await expect(page.getByRole("dialog")).not.toContainText(
    "north customer workspace"
  );
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth
    )
  ).toBe(true);
});

for (const state of ["pending", "deleting", "deleted"] as const) {
  test(`${state} cannot claim a restoration or repeat an unconfirmed operation`, async ({
    page,
  }) => {
    await page.addInitScript((state) => {
      window.fixtureConfig = { cancellationStates: { north: state } };
    }, state);
    await page.goto("/agency/retention-preview/north");
    await expect(
      page.getByText(
        state === "pending"
          ? "Billing update awaiting confirmation"
          : state === "deleting"
            ? "Permanent deletion has started"
            : "Workspace data has been deleted",
        { exact: true }
      )
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Restore access", exact: true })
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Cancel subscription", exact: true })
    ).toHaveCount(0);
  });
}

test("a failed load offers a retry and loads the same account", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.fixtureConfig = {
      failures: { "/billing/cancellation": 100 },
      latency: 30,
    };
  });
  await page.goto("/agency/retention-preview/north");
  await expect(
    page.getByRole("button", { name: "Retry cancellation controls" })
  ).toBeVisible();
  await page.evaluate(() => {
    window.fixtureConfig!.failures = {};
  });
  await page
    .getByRole("button", { name: "Retry cancellation controls" })
    .click();
  await expect(
    page.getByRole("button", { name: "Cancel subscription", exact: true })
  ).toBeVisible();
});
