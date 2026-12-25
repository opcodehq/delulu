// biome-ignore-all lint/performance/useTopLevelRegex: patterns read best beside the assertion
import { expect, test } from "./support.ts";

test("shows what an agent adds without a reload", async ({ page, owner }) => {
  const agent = await owner.agent("Clawdbot");
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Board" })).toBeVisible();
  await agent("add_content", {
    title: "Agent made this reel",
    stage: "created",
    script: "# Script",
    platforms: ["INSTAGRAM"],
    positioning: "Busy founders",
  });
  const created = page.getByRole("region", { name: /^Created/ });
  const card = created.getByRole("button", { name: /Agent made this reel/ });
  await expect(card).toBeVisible({ timeout: 20_000 });
  await expect(card).toContainText("Busy founders");
  await page.goto("/activity");
  await expect(
    page
      .getByRole("listitem")
      .filter({ hasText: "Clawdbot created Agent made this reel" })
  ).toBeVisible();
});

test("moves cards by mouse and by keyboard", async ({ page, owner }) => {
  const { id } = await owner.add({ title: "Move me", stage: "idea" });
  await page.goto("/?search=Move+me");
  const card = page.getByRole("button", { name: /Move me/ });
  const target = page.getByRole("region", { name: /^Created/ });
  const from = (await card.boundingBox())!;
  const to = (await target.boundingBox())!;
  await page.mouse.move(from.x + 40, from.y + 20);
  await page.mouse.down();
  await page.mouse.move(to.x + 80, to.y + 200, { steps: 12 });
  await page.mouse.up();
  await expect(target.getByRole("button", { name: /Move me/ })).toBeVisible();
  await expect.poll(async () => (await owner.read(id)).stage).toBe("created");

  await target.getByRole("button", { name: /Move me/ }).focus();
  await page.keyboard.press("Space");
  await expect(page.getByText("Move me is over Created")).toBeAttached();
  // The pickup needs a frame to settle, far less than a person takes.
  await page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done))
      )
  );
  await page.keyboard.press("ArrowRight");
  await expect(page.getByText("Move me is over Scheduled")).toBeAttached();
  await page.keyboard.press("Space");
  await expect.poll(async () => (await owner.read(id)).stage).toBe("scheduled");
});

test("puts a card back when the move fails", async ({ page, owner }) => {
  const { id } = await owner.add({ title: "Stays put", stage: "idea" });
  await page.route(`**/api/content/${id}`, (route) =>
    route.request().method() === "PATCH"
      ? route.fulfill({ status: 500, json: { error: { message: "Broken" } } })
      : route.fallback()
  );
  await page.goto("/?search=Stays+put");
  const idea = page.getByRole("region", { name: /^Idea/ });
  const card = idea.getByRole("button", { name: /Stays put/ });
  const from = (await card.boundingBox())!;
  const to = (await page
    .getByRole("region", { name: /^Posted/ })
    .boundingBox())!;
  await page.mouse.move(from.x + 40, from.y + 20);
  await page.mouse.down();
  await page.mouse.move(to.x + 60, to.y + 200, { steps: 12 });
  await page.mouse.up();
  await expect(page.getByText("Broken")).toBeVisible();
  await expect(card).toBeVisible();
});

test("captures a burst of ideas from a column", async ({ page, owner }) => {
  await owner.add({ title: "Seed" });
  await page.goto("/");
  await page.getByRole("button", { name: "Add to Scripting" }).click();
  await page.keyboard.type("Burst one");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Burst two");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  const column = page.getByRole("region", { name: /^Scripting/ });
  await expect(column.getByRole("button", { name: /Burst one/ })).toBeVisible();
  await expect(column.getByRole("button", { name: /Burst two/ })).toBeVisible();
});

test("finds a piece by a line in its script", async ({ page, owner }) => {
  await owner.add({
    title: "Untraceable title",
    script: "The marmalade line nobody remembers",
  });
  await page.goto("/content");
  await expect(
    page.getByRole("heading", { name: "All content" })
  ).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("marmalade");
  await page.getByRole("option", { name: /Untraceable title/ }).click();
  await expect(page.getByLabel("Title")).toHaveValue("Untraceable title");

  await page.goto("/content");
  await page.getByLabel("Filter by text").fill("marmalade");
  await expect(page).toHaveURL(/search=marmalade/);
  await expect(page.getByRole("listitem")).toHaveCount(1);
});

test("archives and undoes it", async ({ page, owner }) => {
  await owner.add({ title: "Old idea" });
  await page.goto("/content?search=Old+idea");
  const row = page.getByRole("button", { name: /Old idea/ });
  await row.click();
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Archive" }).click();
  await expect(row).toBeHidden();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(row).toBeVisible();
});

test("keeps an idea that failed to save, even after moving on", async ({
  page,
  owner,
}) => {
  await owner.add({ title: "Seed" });
  await page.goto("/");
  let down = true;
  await page.route("**/api/content", (route) =>
    down && route.request().method() === "POST"
      ? route.abort()
      : route.fallback()
  );
  await page.getByRole("button", { name: "Add to Idea" }).click();
  const field = page.getByLabel("New title in Idea");
  await field.fill("Fragile idea");
  await field.press("Enter");
  await field.fill("Second fragile idea");
  await page.getByRole("heading", { name: "Board" }).click();
  await expect(field).toBeHidden();
  const failed = page.locator("[data-sonner-toast]");
  await expect(failed).toHaveCount(2);
  down = false;
  for (const title of ["Second fragile idea", "Fragile idea"]) {
    await failed
      .filter({ hasText: `"${title}"` })
      .getByRole("button", { name: "Try again" })
      .click();
    await expect(
      page.getByRole("button", { name: new RegExp(`^${title}`) })
    ).toBeVisible();
  }
});

test("clears a search that was still being typed", async ({ page, owner }) => {
  await owner.add({ title: "Seed" });
  await page.goto("/content?platform=TIKTOK&format=reel");
  await page.getByLabel("Filter by text").fill("late");
  await page.getByRole("button", { name: "Clear" }).click();
  await page.waitForTimeout(500);
  await expect(page).toHaveURL("/content");
  await expect(page.getByLabel("Filter by text")).toHaveValue("");
});

test("shows everything a filtered column counted", async ({ page, owner }) => {
  const tag = "see-all";
  await Promise.all(
    Array.from({ length: 41 }, (_, index) =>
      owner.add({ title: `Many ${index}`, stage: "scripting", tags: [tag] })
    )
  );
  await page.goto(`/?tag=${tag}`);
  await page.getByRole("link", { name: "See all 41" }).click();
  await expect(page).toHaveURL(`/content?tag=${tag}&stage=scripting`);
});

test("says when search fails and tries again", async ({ page, owner }) => {
  await owner.add({ title: "Findable" });
  await page.goto("/");
  let down = true;
  await page.route(/\/api\/docs\?/, (route) =>
    down
      ? route.fulfill({
          status: 422,
          json: { error: { code: "x", message: "Broken" } },
        })
      : route.fallback()
  );
  await expect(page.getByRole("heading", { name: "Board" })).toBeVisible();
  await page.keyboard.press("Control+k");
  const dialog = page.getByRole("dialog", { name: "Search" });
  await expect(dialog.getByRole("alert")).toContainText("Broken");
  const retry = dialog.getByRole("button", { name: "Try again" });
  await retry.press("Tab");
  await expect(dialog.getByPlaceholder("Search titles")).toBeFocused();
  down = false;
  await retry.press("Enter");
  await expect(dialog.getByRole("alert")).toBeHidden();
  await expect(dialog.getByText("Findable").first()).toBeVisible();
});

test("returns focus to what opened a dialog", async ({ page, owner }) => {
  await owner.add({ title: "Seed" });
  await owner.agent("Focus bot");
  await page.goto("/settings");
  const revoke = page
    .getByRole("listitem")
    .filter({ hasText: "Focus bot" })
    .getByRole("button", { name: "Revoke" });
  await revoke.press("Enter");
  await expect(
    page.getByRole("dialog", { name: "Revoke Focus bot?" })
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(revoke).toBeFocused();

  for (const name of [/^Search/, "New"]) {
    const opener = page
      .getByRole("navigation")
      .getByRole("button", { name, exact: true });
    await opener.press("Enter");
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(opener).toBeFocused();
  }
});
