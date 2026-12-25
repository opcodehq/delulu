// biome-ignore-all lint/performance/useTopLevelRegex: patterns read best beside the assertion
import { delulu, expect, test } from "./support.ts";

// These share one stand-in for Delulu.
test.describe.configure({ mode: "serial" });

test("posts to the matching account and follows it until it is live", async ({
  page,
  owner,
}) => {
  const { id } = await owner.add({
    title: "Ready reel",
    stage: "created",
    caption: "Out now",
    platforms: ["INSTAGRAM"],
  });
  await page.goto(`/content/${id}`);
  await page.getByRole("button", { name: "Post", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("button", { name: "delulu", exact: true })
  ).toHaveAttribute("aria-pressed", "true");
  await expect(dialog.getByLabel("Post text")).toHaveValue("Out now");

  // TikTok needs an explicit audience, so posting waits for one.
  await dialog.getByRole("button", { name: "delulu.tt" }).click();
  const submit = dialog.getByRole("button", { name: "Post to 2 accounts" });
  await expect(submit).toBeDisabled();
  await dialog.getByRole("button", { name: /TikTok audience/ }).click();
  await page.getByRole("menuitemradio", { name: "Everyone" }).click();
  await submit.click();

  const deliveries = page.getByTestId("deliveries");
  await expect(deliveries).toContainText("Publishing");
  await expect(page.getByRole("button", { name: /^Stage/ })).toHaveText(
    "Scheduled"
  );
  const { posts } = await delulu();
  const post = posts.at(-1);
  expect(post.targets).toHaveLength(2);
  await delulu({ publish: post.id });
  await expect(deliveries).toContainText("Posted", { timeout: 15_000 });
  await expect(page.getByRole("button", { name: /^Stage/ })).toHaveText(
    "Posted"
  );
});

test("never posts twice after a lost reply", async ({ page, owner }) => {
  const { id } = await owner.add({
    title: "Shaky network",
    caption: "Once only",
    platforms: ["INSTAGRAM"],
  });
  const before = (await delulu({ loseNextReply: true })).posts.length;
  await page.goto(`/content/${id}`);
  await page.getByRole("button", { name: "Post", exact: true }).click();
  await page.getByRole("button", { name: "Post to 1 account" }).click();
  const deliveries = page.getByTestId("deliveries");
  await expect(deliveries).toContainText("Not confirmed");
  await page.getByRole("button", { name: "Check again" }).click();
  await expect(deliveries).toContainText("Publishing");
  expect((await delulu()).posts.length).toBe(before + 1);
});

test("schedules for a suggested time or any time from the calendar", async ({
  page,
  owner,
}) => {
  const { id } = await owner.add({
    title: "Later",
    caption: "Not yet",
    platforms: ["INSTAGRAM"],
  });
  await page.goto(`/content/${id}`);
  await page.getByRole("button", { name: "Post", exact: true }).click();
  const when = page.getByRole("button", { name: /^When/ });
  await expect(when).toHaveAccessibleName("When: Now");
  await when.click();
  await page.getByRole("button", { name: /^Tomorrow morning/ }).click();
  await expect(when).toHaveAccessibleName("When: Tomorrow at 9:00 AM");

  await when.click();
  await page.getByRole("button", { name: /^Pick a date and time/ }).click();
  // Every month starts under its own weekday. Three in a row cannot all start
  // on a Sunday, where a collapsed first week would go unnoticed.
  for (const ahead of [0, 1, 2]) {
    const weekday = await page.evaluate((months) => {
      const today = new Date();
      today.setDate(today.getDate() + 1);
      return new Date(
        today.getFullYear(),
        today.getMonth() + months,
        1
      ).getDay();
    }, ahead);
    // Both measured in one frame, because the popover may still be moving.
    const offset = await page.getByRole("grid").evaluate((grid, column) => {
      const first = [...grid.querySelectorAll("tbody button")].find(
        (day) => day.textContent === "1"
      );
      const header = grid.querySelectorAll("th")[column];
      return first && header
        ? Math.abs(
            first.getBoundingClientRect().x - header.getBoundingClientRect().x
          )
        : null;
    }, weekday);
    expect(offset).not.toBeNull();
    expect(offset).toBeLessThan(2);
    await page.getByRole("button", { name: /next month/i }).click();
  }
  const time = page.getByLabel("Time", { exact: true });
  await time.fill("");
  await expect(page.getByRole("button", { name: "Set time" })).toBeDisabled();
  await time.fill("14:35");
  await page.getByRole("button", { name: "Set time" }).click();
  await expect(when).toHaveAccessibleName("When: Tomorrow at 2:35 PM");

  await page.getByRole("button", { name: "Schedule to 1 account" }).click();
  await expect(
    page.getByRole("dialog", { name: "Post with Delulu" })
  ).toBeHidden();
  const expected = await page.evaluate(() => {
    const at = new Date();
    at.setDate(at.getDate() + 1);
    at.setHours(14, 35, 0, 0);
    return at.toISOString();
  });
  expect((await delulu()).posts.at(-1).targets[0].scheduledAt).toBe(expected);
});

test("does not post again when only the answer was lost", async ({
  page,
  owner,
}) => {
  const { id } = await owner.add({
    title: "Lost answer",
    caption: "Once",
    platforms: ["INSTAGRAM"],
  });
  const before = (await delulu()).posts.length;
  // The server gets the request and the page never hears back.
  let lost = false;
  await page.route(`**/api/content/${id}/deliveries`, async (route) => {
    if (route.request().method() !== "POST" || lost) {
      return route.fallback();
    }
    lost = true;
    await route.fetch();
    await route.abort();
  });
  await page.goto(`/content/${id}`);
  await page.getByRole("button", { name: "Post", exact: true }).click();
  const submit = page.getByRole("button", { name: "Post to 1 account" });
  await submit.click();
  await expect(page.getByText("Could not reach Pipeline")).toBeVisible();
  await submit.click();
  await expect(
    page.getByRole("dialog", { name: "Post with Delulu" })
  ).toBeHidden();
  await expect(page.getByTestId("deliveries")).toContainText("Publishing");
  expect((await delulu()).posts.length).toBe(before + 1);
});

test("recognises a lost send after the form was closed", async ({
  page,
  owner,
}) => {
  const { id } = await owner.add({
    title: "Closed too soon",
    caption: "Once",
    platforms: ["INSTAGRAM"],
  });
  const before = (await delulu()).posts.length;
  let lost = false;
  await page.route(`**/api/content/${id}/deliveries`, async (route) => {
    if (route.request().method() !== "POST" || lost) {
      return route.fallback();
    }
    lost = true;
    await route.fetch();
    await route.abort();
  });
  const post = async () => {
    await page.goto(`/content/${id}`);
    await page.getByRole("button", { name: "Post", exact: true }).click();
    await page.getByRole("button", { name: "Post to 1 account" }).click();
  };
  const dialog = page.getByRole("dialog", { name: "Post with Delulu" });
  await post();
  await expect(page.getByText("Could not reach Pipeline")).toBeVisible();
  // A new page, as after closing the tab.
  await post();
  await expect(dialog).toBeHidden();
  expect((await delulu()).posts.length).toBe(before + 1);
  // Now that the first is known, sending again is a choice.
  await post();
  await expect(dialog).toBeHidden();
  expect((await delulu()).posts.length).toBe(before + 2);
});

test("warns before giving up on a post that may be live", async ({
  page,
  owner,
}) => {
  const { id } = await owner.add({
    title: "Maybe live",
    caption: "Hm",
    platforms: ["INSTAGRAM"],
  });
  await delulu({ loseNextReply: true });
  await page.goto(`/content/${id}`);
  await page.getByRole("button", { name: "Post", exact: true }).click();
  await page.getByRole("button", { name: "Post to 1 account" }).click();
  await page.getByRole("button", { name: "Dismiss" }).click();
  const warning = page.getByRole("dialog", {
    name: "Stop tracking this post?",
  });
  await expect(warning).toContainText("could publish it twice");
  await warning.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByTestId("deliveries")).toContainText("Not confirmed");
  await page.getByRole("button", { name: "Dismiss" }).click();
  await warning.getByRole("button", { name: "Dismiss anyway" }).click();
  await expect(page.getByTestId("deliveries")).toBeHidden();
});
