import { expect, test } from "@playwright/test";
import { guardFixtureRequests } from "./fixture-guards";

guardFixtureRequests();

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    window.fixtureConfig = { revisionPost: "scheduled", connections: true };
  });
});

test("the scheduled list shows selected content and identifies a newer draft", async ({
  page,
}) => {
  await page.goto("/posts?status=scheduled");
  await expect(
    page.getByText("Scheduled caption", { exact: true })
  ).toBeVisible();
  await expect(page.getByText("Newer draft", { exact: true })).toBeVisible();
  await expect(
    page.getByText("New draft caption", { exact: true })
  ).toHaveCount(0);
});

test("saving the editable draft sends its revision without replacing selected content", async ({
  page,
}) => {
  await page.goto("/post/post_fixture0001");
  const content = page.getByRole("textbox", { name: "Post content" });
  await expect(content).toHaveValue("New draft caption");
  await expect(
    page.getByRole("status").filter({ hasText: "Editing a draft revision" })
  ).toBeVisible();
  await content.fill("An additional draft edit");
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() => window.fixtureConfig?.revisionWrites?.length ?? 0)
    )
    .toBe(1);
  const writes = await page.evaluate(
    () => window.fixtureConfig?.revisionWrites
  );
  expect(writes?.[0]).toMatchObject({
    expectedDraftVersion: 3,
    replaceSelectedRevision: false,
    intent: "draft",
  });
});

test("explicit replacement sends the draft precondition and selection intent", async ({
  page,
}) => {
  await page.goto("/post/post_fixture0001");
  await expect(page.getByRole("textbox", { name: "Post content" })).toHaveValue(
    "New draft caption"
  );
  await page
    .getByRole("button", { name: "Replace selected publication", exact: true })
    .click();
  await expect
    .poll(() =>
      page.evaluate(() => window.fixtureConfig?.revisionWrites?.length ?? 0)
    )
    .toBe(1);
  const writes = await page.evaluate(
    () => window.fixtureConfig?.revisionWrites
  );
  expect(writes?.[0]).toMatchObject({
    expectedDraftVersion: 3,
    replaceSelectedRevision: true,
  });
});

test("published content can save a newer draft while replacement is disabled", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.fixtureConfig = { revisionPost: "published", connections: true };
  });
  await page.goto("/post/post_fixture0001");
  await expect(page.getByRole("textbox", { name: "Post content" })).toHaveValue(
    "New draft caption"
  );
  await expect(
    page.getByRole("button", { name: "Save draft", exact: true })
  ).toBeEnabled();
  await expect(
    page.getByRole("button", {
      name: "Replace selected publication",
      exact: true,
    })
  ).toBeDisabled();
});
