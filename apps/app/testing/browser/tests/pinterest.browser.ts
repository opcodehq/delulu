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
  const title = page.getByRole("textbox", { name: "Pin title", exact: true });
  await expect(title).toHaveValue("Blue vase");
  await title.clear();
  await expect(title).toHaveValue("");
  await title.fill("a".repeat(101));
  await expect(title).toHaveValue("a".repeat(100));
  await title.fill("Market finds");
  await expect(title).toBeFocused();
  expect((await title.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await page.screenshot({ path: test.info().outputPath("pin-title.png") });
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
  const section = page.getByLabel("Board section ID", { exact: true });
  const board = page.getByLabel("Board ID", { exact: true });
  const click = (name: string) =>
    page.getByRole("button", { name, exact: true }).click();
  await click("Browse sections");
  await expect(page.getByText("No sections on this page.")).toBeVisible();
  await expect(section).toHaveValue("333");
  await board.fill("777");
  await expect(section).toHaveValue("");
  await click("Browse sections");
  await expect(
    page.getByRole("button", { name: "Retry sections" })
  ).toBeVisible();
  await expect(board).toHaveValue("777");
  await click("Browse boards");
  await click("Next boards");
  await click("Previous boards");
  await click("Next boards");
  await click("Travel 999");
  await expect(board).toHaveValue("999");
  await expect(
    page.getByRole("button", { name: "Retry sections" })
  ).toHaveCount(0);
  await click("Browse sections");
  await click("Markets 888");
  await expect(section).toHaveValue("888");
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
  const mobile = await settingsSheet.isVisible();
  if (mobile) {
    await click("Preview post");
  }
  const preview = mobile
    ? page.getByRole("dialog", { name: "Post preview" })
    : page.getByRole("complementary", { name: "Post settings" });
  await expect(
    preview.getByText("Market finds", { exact: true })
  ).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("pin-preview.png") });
  if (mobile) {
    await preview.getByRole("button", { name: "Close", exact: true }).click();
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
    groups: [
      { segments: [{ title: "Market finds", text: "New draft caption" }] },
    ],
    targets: [
      {
        settings: {
          platform: "PINTEREST",
          values: {
            boardId: "999",
            boardSectionId: "888",
            destinationLink: "https://shop.example.test/new",
          },
        },
      },
    ],
  });
});

test("video Pins edit the same title without losing the media", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.fixtureConfig = {
      revisionPost: "scheduled",
      pinterestPost: true,
      pinterestVideo: true,
      connections: true,
    };
  });
  await page.goto("/post/post_fixture0001");
  await expect(
    page.getByRole("textbox", { name: "Caption", exact: true })
  ).toHaveValue("New draft caption");
  const title = page.getByRole("textbox", { name: "Pin title", exact: true });
  await expect(title).toHaveValue("Blue vase");
  await title.fill("Market tour");
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => window.fixtureConfig?.revisionWrites?.[0]))
    .toMatchObject({
      intent: "draft",
      replaceSelectedRevision: false,
      groups: [
        {
          segments: [
            { title: "Market tour", media: [{ id: "media_pin123456789" }] },
          ],
        },
      ],
    });
});
