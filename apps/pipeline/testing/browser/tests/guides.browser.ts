import type { Page } from "@playwright/test";
import { expect, test } from "./support.ts";

const INSET_RING = /3px inset/;

// Scrollbars that take up room, as they do with a mouse on most systems.
test.use({ launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] } });

// Everything between guides has one on each side and stays 1px away from it.
const enclosed = { top: 1, bottom: 1, left: 1, right: 1, drawn: true };

const measureFrames = (page: Page) =>
  page.locator(".rails .frame").evaluateAll((nodes) =>
    nodes.map((frame) => {
      const rails = frame.closest(".rails") as Element;
      const across = getComputedStyle(frame, "::before");
      const down = getComputedStyle(rails, "::before");
      const at = frame.getBoundingClientRect();
      const column = rails.getBoundingClientRect();
      // How far the inner edge of a line is outside the box that draws it.
      const beyond = (style: CSSStyleDeclaration, side: string) =>
        -["", "margin-", "border-"].reduce((sum, part) => {
          const name = `${part}${side}${part === "border-" ? "-width" : ""}`;
          return sum + Number.parseFloat(style.getPropertyValue(name));
        }, 0);
      const round = (value: number) => Math.round(value * 10) / 10;
      return {
        top: round(beyond(across, "top")),
        bottom: round(beyond(across, "bottom")),
        left: round(at.left - column.left + beyond(down, "left")),
        right: round(column.right - at.right + beyond(down, "right")),
        drawn:
          [across, down].every(
            (style) =>
              style.content !== "none" &&
              style.display !== "none" &&
              style.visibility === "visible" &&
              style.opacity === "1"
          ) &&
          [
            across.borderTopStyle,
            across.borderBottomStyle,
            down.borderLeftStyle,
            down.borderRightStyle,
          ].every((style) => style === "dotted"),
      };
    })
  );

const measureCards = (page: Page) =>
  page.locator(".guide-stack > *").evaluateAll((items) =>
    items.map((item) => {
      const column = item.closest("section") as Element;
      const next = column.nextElementSibling;
      const over =
        item.previousElementSibling ?? (column.firstElementChild as Element);
      const at = (item.firstElementChild as Element).getBoundingClientRect();
      const edges = column.getBoundingClientRect();
      const own = getComputedStyle(item);
      const sides = getComputedStyle(column);
      const px = Number.parseFloat;
      const round = (value: number) => Math.round(value * 10) / 10;
      return {
        top: round(at.top - over.getBoundingClientRect().bottom),
        bottom: round(
          item.getBoundingClientRect().bottom -
            px(own.borderBottomWidth) -
            at.bottom
        ),
        left: round(at.left - edges.left - px(sides.borderLeftWidth)),
        right: round(edges.right - px(sides.borderRightWidth) - at.right),
        drawn: [
          getComputedStyle(over).borderBottomStyle,
          own.borderBottomStyle,
          sides.borderLeftStyle,
          // The last column closes itself. The others end at the next one's.
          next
            ? getComputedStyle(next).borderLeftStyle
            : sides.borderRightStyle,
        ].every((style) => style === "dotted"),
      };
    })
  );

const expectEnclosed = (found: object[]) => {
  expect(found.length).toBeGreaterThan(0);
  for (const each of found) {
    expect(each).toEqual(enclosed);
  }
};

for (const path of [
  "/settings",
  "/activity",
  "/content",
  "/content/:id",
  "/content?open=:id",
  "/docs/:doc",
]) {
  test(`encloses every frame on ${path}`, async ({ page, owner }) => {
    const { id } = await owner.add({ title: "Framed" });
    const agent = await owner.agent("Guide bot");
    const doc = await agent("save_doc", { title: "Framed doc", body: "Text" });
    await page.goto(path.replace(":id", id).replace(":doc", doc.id));
    await expect(page.locator(".rails .frame").first()).toBeVisible();
    await page.waitForLoadState("networkidle");
    expectEnclosed(await measureFrames(page));
  });
}

test("notices a guide that is not drawn", async ({ page }) => {
  await page.goto("/settings");
  await expect(page.getByLabel("Agent name")).toBeVisible();
  expectEnclosed(await measureFrames(page));
  for (const guide of [".rails", ".rails .frame"]) {
    const style = await page.addStyleTag({
      content: `${guide}::before { content: none !important; }`,
    });
    expect((await measureFrames(page))[0]?.drawn).toBe(false);
    await style.evaluate((node) => (node as Element).remove());
  }
  expectEnclosed(await measureFrames(page));
});

for (const deviceScaleFactor of [1.25, 1.5, 2, 3]) {
  test.describe(`at ${deviceScaleFactor}x`, () => {
    test.use({ deviceScaleFactor });
    test("keeps the same gap", async ({ page, owner }) => {
      await owner.add({ title: "Sharp" });
      await page.goto("/settings");
      await expect(page.getByLabel("Agent name")).toBeVisible();
      expectEnclosed(await measureFrames(page));
      await page.goto("/?search=Sharp");
      await expect(
        page.getByRole("button", { name: "Sharp" }).first()
      ).toBeVisible();
      expectEnclosed(await measureCards(page));
    });
  });
}

test("encloses every card in a column that scrolls", async ({
  page,
  owner,
}) => {
  const tag = "guide-stack";
  await Promise.all(
    Array.from({ length: 41 }, (_, index) =>
      owner.add({
        // One long word must not widen the column either.
        title: index ? `Stacked ${index}` : "Unbroken".repeat(20),
        stage: "posted",
        tags: [tag],
      })
    )
  );
  await page.goto(`/?tag=${tag}`);
  const all = page.getByRole("link", { name: "See all 41" });
  await expect(all).toBeAttached();
  const cards = await measureCards(page);
  expect(cards).toHaveLength(41);
  expectEnclosed(cards);

  // Its focus ring has no room outside, so it is drawn inside.
  await all.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(all).toBeFocused();
  await expect(all).toBeInViewport({ ratio: 1 });
  await expect(all).toHaveCSS("box-shadow", INSET_RING);
});
