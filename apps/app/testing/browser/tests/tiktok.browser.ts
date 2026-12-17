import { expect, test } from "@playwright/test";
import { guardFixtureRequests } from "./fixture-guards";

guardFixtureRequests();
test("bulk TikTok requires creator choices on every selection", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.fixtureConfig = { tiktokCreator: "private" };
  });
  await page.goto("/bulk-upload");
  const creator = page.getByText("Studio Films", { exact: true }).first();
  await creator.click();
  const privacy = page.getByRole("combobox", { name: "Privacy Level" });
  await expect(privacy).toHaveText("Select privacy level");
  const comments = page.getByRole("switch", { name: "Allow Comment" });
  await expect(comments).toBeDisabled();
  await privacy.click();
  await expect(page.getByRole("option", { name: "Everyone" })).toHaveCount(0);
  await page.getByRole("option", { name: "Only me" }).click();
  await expect(comments).not.toBeChecked();
  await expect(page.getByRole("switch", { name: "Allow Duet" })).toBeDisabled();
  await comments.focus();
  await page.keyboard.press("Space");
  await expect(comments).toBeChecked();
  const disclosure = page.getByRole("switch", {
    name: "Content Disclosure Setting",
  });
  await expect(disclosure).not.toBeChecked();
  await disclosure.click();
  await expect(
    page.getByRole("switch", { name: "Branded content" })
  ).toBeDisabled();
  await page.getByRole("switch", { name: "Your brand" }).click();
  await expect(
    page.getByText('Your video will be labeled "Promotional content"', {
      exact: false,
    })
  ).toBeVisible();
  await creator.click();
  await expect(privacy).toHaveCount(0);
  await creator.click();
  await expect(privacy).toHaveText("Select privacy level");
  await expect(comments).not.toBeChecked();
});
test("single post TikTok starts without a public audience", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.fixtureConfig = { tiktokCreator: "public" };
  });
  await page.goto("/post");
  await page.getByRole("button", { name: "Studio Films", exact: true }).click();
  const open = page.getByRole("button", { name: "Open post settings" });
  const mobile = await open.isVisible();
  if (mobile) {
    await open.click();
  }
  const settings = page.getByRole(mobile ? "dialog" : "complementary", {
    name: "Post settings",
  });
  const missingPrivacy = settings.getByText(
    "Studio Films: Choose TikTok privacy in channel options"
  );
  await expect(missingPrivacy).toBeVisible();
  await page.getByRole("button", { name: "Studio Films options" }).click();
  const privacy = page.getByRole("combobox", { name: "Privacy Level" });
  await expect(privacy).toHaveText("Select privacy level");
  await privacy.click();
  await page.getByRole("option", { name: "Friends", exact: true }).click();
  await expect(privacy).toHaveText("Friends");
  await expect(
    page.getByRole("switch", { name: "Allow Comment" })
  ).not.toBeChecked();
  await page.keyboard.press("Escape");
  if (mobile) {
    await expect(settings).toBeHidden();
    await open.click();
    await expect(settings).toBeVisible();
  }
  await expect(missingPrivacy).toHaveCount(0);
  await expect(
    settings.getByText(
      "Studio Films: TikTok requires a video or at least one photo",
      { exact: true }
    )
  ).toBeVisible();
});

const reviewQueue = /Review queue/;
test("approvers see the selected TikTok audience, interactions and disclosures", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.fixtureConfig = {
      team: { role: "approver", publicShareLinks: false },
      revisionPost: "scheduled",
      pendingReview: true,
      tiktokCreator: "public",
    };
  });
  await page.goto("/posts");
  await page.getByRole("combobox").filter({ hasText: "Draft" }).click();
  await page.getByRole("option", { name: reviewQueue }).click();
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Approve post" });
  for (const line of [
    "TikTok audience · Friends",
    "Interactions · Comments, Stitch",
    "Disclosure · Your brand and paid partnership",
    "AI-generated label · On",
  ]) {
    await expect(dialog.getByText(line, { exact: true })).toBeVisible();
  }
});
