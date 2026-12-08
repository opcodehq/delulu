import { expect, test } from "@playwright/test";
import { guardFixtureRequests } from "./fixture-guards";

guardFixtureRequests();

test("saved Pinterest destinations load and edits preserve the scheduled selection", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.fixtureConfig = {
      revisionPost: "scheduled",
      pinterestPost: true,
      connections: true,
    };
  });
  await page.goto("/post/post_fixture0001");
  await expect(page.getByRole("textbox", { name: "Post content" })).toHaveValue(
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
  await expect(page.getByLabel("Board ID", { exact: true })).toHaveValue("222");
  await expect(
    page.getByLabel("Board section ID", { exact: true })
  ).toHaveValue("333");
  await expect(
    page.getByLabel("Destination link", { exact: true })
  ).toHaveValue("https://shop.example.test/vase");
  await page.getByLabel("Board ID", { exact: true }).fill("999");
  await page
    .getByLabel("Destination link", { exact: true })
    .fill("https://shop.example.test/new");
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
          platform: "PINTEREST",
          values: {
            boardId: "999",
            boardSectionId: "333",
            destinationLink: "https://shop.example.test/new",
          },
        },
      },
    ],
  });
});
