import { expect, test } from "@playwright/test";
import type { FixtureConfig } from "../fixtures";
import { guardFixtureRequests } from "./fixture-guards";

guardFixtureRequests();
const reviewQueue = /Review queue/;
const video: NonNullable<FixtureConfig["reviewPublication"]> = {
  connectionId: "connection_youtube",
  settings: {
    platform: "YOUTUBE",
    values: {
      privacy: "UNLISTED",
      madeForKids: false,
      containsSyntheticMedia: true,
      category: { id: "22", regionCode: "GB" },
    },
  },
  segments: [
    {
      text: "Scheduled caption",
      tags: ["selected video", "launch"],
      media: [{ id: "media_video1234567" }],
    },
  ],
};

test("YouTube tags restore and save independently of the scheduled revision", async ({
  page,
}) => {
  await page.addInitScript((reviewPublication) => {
    window.fixtureConfig = {
      revisionPost: "scheduled",
      reviewPublication,
      connections: true,
    };
  }, video);
  await page.goto("/post/post_fixture0001");
  const tags = page.getByRole("textbox", { name: "YouTube tags", exact: true });
  await expect(tags).toHaveValue("new draft\nstudio");
  await tags.clear();
  await expect(page.getByText("0 / 500", { exact: true })).toBeVisible();
  await tags.fill("a".repeat(501));
  await expect(tags).toHaveAttribute("aria-invalid", "true");
  await tags.fill("launch day");
  await tags.press("Enter");
  await page.keyboard.insertText("film, art");
  await expect(tags).toBeFocused();
  await expect(page.getByText("24 / 500", { exact: true })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("youtube-tags.png") });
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
    groups: [{ segments: [{ tags: ["launch day", "film, art"] }] }],
  });
});

test("YouTube review shows the selected audience, disclosures and tags", async ({
  page,
}) => {
  await page.addInitScript((reviewPublication) => {
    window.fixtureConfig = {
      team: { role: "approver", publicShareLinks: false },
      revisionPost: "scheduled",
      pendingReview: true,
      reviewPublication,
    };
  }, video);
  await page.goto("/posts");
  await page.getByRole("combobox").filter({ hasText: "Draft" }).click();
  await page.getByRole("option", { name: reviewQueue }).click();
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Approve post" });
  for (const line of [
    "YouTube visibility · Unlisted",
    "Made for kids · No",
    "Altered or synthetic content · Yes",
    "Paid product placement · Unspecified",
    "Category · 22 (GB)",
    "YouTube title · Scheduled caption",
    "YouTube tags · selected video · launch",
  ]) {
    await expect(dialog.getByText(line, { exact: true })).toBeVisible();
  }
  await expect(dialog).not.toContainText("new draft");
  await page.screenshot({ path: test.info().outputPath("youtube-review.png") });
});
