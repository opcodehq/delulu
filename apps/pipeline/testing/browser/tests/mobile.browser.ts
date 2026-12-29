// biome-ignore-all lint/performance/useTopLevelRegex: patterns read best beside the assertion
import { expect, test } from "./support.ts";

test("reads, moves and finds content on a phone", async ({ page, owner }) => {
  const { id } = await owner.add({
    title: "Phone reading with a title long enough to need a second line",
    stage: "created",
    script:
      "## Hook\n\n| Time | Shot |\n|---|---|\n| 0:00 | A long description of the first shot |",
    platforms: ["INSTAGRAM", "TIKTOK", "YOUTUBE", "LINKEDIN"],
    tags: ["one", "two"],
  });
  await page.goto("/content?search=Phone+reading");
  await page.getByRole("button", { name: /Phone reading/ }).click();
  await expect(page.getByRole("heading", { name: "Hook" })).toBeVisible();
  // Wide tables scroll inside themselves, never the page.
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth
    )
  ).toBe(true);
  await page
    .getByRole("complementary", { name: "Content" })
    .getByRole("button", { name: /^Stage/ })
    .click();
  await page.getByRole("menuitemradio", { name: "Posted" }).click();
  await expect.poll(async () => (await owner.read(id)).stage).toBe("posted");
  await page.getByRole("button", { name: "Close" }).click();
  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByRole("button", { name: /^Workspace/ }).click();
  const option = page.getByRole("menuitemradio", { name: "Side project" });
  // Measured once the menu has finished scaling in.
  await expect
    .poll(async () => (await option.boundingBox())?.height)
    .toBeGreaterThanOrEqual(44);
  await page.keyboard.press("Escape");
  await page.getByRole("link", { name: "Settings" }).click();
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  await expect(page.getByRole("dialog")).toBeHidden();
});

test("moves focus into the open piece and back to its card", async ({
  page,
  owner,
}) => {
  await owner.add({ title: "Focus me" });
  await page.goto("/content?search=Focus");
  const card = page.getByRole("button", { name: /Focus me/ });
  await card.focus();
  await page.keyboard.press("Enter");
  const panel = page.getByRole("complementary", { name: "Content" });
  await expect(panel).toBeFocused();
  // Tab goes around the piece and never to what it covers.
  for (let presses = 0; presses < 25; presses += 1) {
    await page.keyboard.press("Tab");
    expect(
      await page.evaluate(() => {
        const at = document.activeElement;
        return at === document.body || Boolean(at?.closest("aside"));
      })
    ).toBe(true);
  }
  await page.getByRole("button", { name: "Close" }).click();
  await expect(card).toBeFocused();
});

test("ignores a link that opens nothing", async ({ page, owner }) => {
  await owner.add({ title: "Reachable" });
  await page.goto("/content?search=Reachable&open=");
  await page.getByRole("button", { name: /Reachable/ }).click();
  await expect(
    page.getByRole("complementary", { name: "Content" })
  ).toBeVisible();
});

for (const path of ["/", "/content", "/settings", "/content/:id"]) {
  test(`every control on ${path} is easy to tap`, async ({ page, owner }) => {
    const { id } = await owner.add({
      title: "Tap targets",
      tags: ["tag"],
      links: [{ url: "https://example.com" }],
    });
    await page.goto(path.replace(":id", id));
    await expect(page.getByRole("button", { name: "Menu" })).toBeVisible();
    await page.waitForLoadState("networkidle");
    const small = await page
      .locator("button:visible, main a:visible")
      .evaluateAll((nodes) =>
        nodes
          // Links inside a sentence follow the text size.
          .filter((node) => !node.closest("p"))
          .map((node) => ({
            name: node.getAttribute("aria-label") ?? node.textContent,
            height: Math.round(node.getBoundingClientRect().height),
          }))
          .filter(({ height }) => height < 44)
      );
    expect(small).toEqual([]);
  });
}

test("fits long workspace names on a phone when Pipeline is not open", async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem("fixture:person", "noor")
  );
  await page.route("**/api/session", async (route) => {
    const response = await route.fetch();
    const session = await response.json();
    await route.fulfill({
      response,
      json: {
        ...session,
        workspaces: Array.from({ length: 12 }, (_, index) => ({
          ...session.workspaces[0],
          id: `workspace_long${index}_${"0".repeat(40)}`,
          name: `A workspace with a name much too long for a phone ${index}`,
        })),
      },
    });
  });
  await page.goto("/");
  // The first and last things on the page can both be reached.
  await page.getByRole("button", { name: "Use another account" }).tap({
    trial: true,
  });
  const heading = page.getByRole("heading", { level: 1 });
  await heading.scrollIntoViewIfNeeded();
  await expect(heading).toBeInViewport({ ratio: 1 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth
    )
  ).toBe(true);
  // The page scrolls inside main, so the document alone would not show it.
  expect(
    await page
      .getByRole("main")
      .evaluate((main) => main.scrollWidth <= main.clientWidth)
  ).toBe(true);
  for (const button of await page.getByRole("button").all()) {
    expect((await button.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  }
});
