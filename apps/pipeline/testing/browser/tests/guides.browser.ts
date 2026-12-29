import { expect, test } from "./support.ts";

// Everything between guides has one on each side and stays 1px away from it.
const enclosed = { top: 1, bottom: 1, left: 1, right: 1, dotted: true };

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
    const frames = await page.locator(".rails .frame").evaluateAll((nodes) =>
      nodes.map((frame) => {
        const rails = frame.closest(".rails") as Element;
        const across = getComputedStyle(frame, "::before");
        const down = getComputedStyle(rails, "::before");
        const at = frame.getBoundingClientRect();
        const column = rails.getBoundingClientRect();
        const px = Number.parseFloat;
        return {
          top: -px(across.top) - px(across.borderTopWidth),
          bottom: -px(across.bottom) - px(across.borderBottomWidth),
          left:
            at.left - column.left - px(down.left) - px(down.borderLeftWidth),
          right:
            column.right -
            at.right -
            px(down.right) -
            px(down.borderRightWidth),
          dotted: [
            across.borderTopStyle,
            across.borderBottomStyle,
            down.borderLeftStyle,
            down.borderRightStyle,
          ].every((style) => style === "dotted"),
        };
      })
    );
    expect(frames.length).toBeGreaterThan(0);
    for (const frame of frames) {
      expect(frame).toEqual(enclosed);
    }
  });
}

test("encloses every card on the board", async ({ page, owner }) => {
  await owner.add({ title: "Upper card", stage: "posted" });
  await owner.add({ title: "Lower card", stage: "posted" });
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Lower card" })).toBeVisible();
  const cards = await page.locator(".guide-stack").evaluateAll((stacks) =>
    stacks.flatMap((stack) => {
      const column = stack.parentElement as Element;
      const header = stack.previousElementSibling as Element;
      const next = column.nextElementSibling;
      const px = Number.parseFloat;
      const sides = getComputedStyle(column);
      // The last column closes itself. The others end at the next one's line.
      const closing = next ? getComputedStyle(next).borderLeftStyle : null;
      const inner = column.getBoundingClientRect();
      return [...stack.children].map((card, index) => {
        const at = card.getBoundingClientRect();
        const below = getComputedStyle(card, "::after");
        const above = stack.children[index - 1];
        // Where the line over this card ends.
        const line = above
          ? above.getBoundingClientRect().bottom -
            px(getComputedStyle(above, "::after").bottom)
          : header.getBoundingClientRect().bottom;
        return {
          top: at.top - line,
          bottom: -px(below.bottom) - px(below.borderBottomWidth),
          left: Math.round(at.left - inner.left - px(sides.borderLeftWidth)),
          right: Math.round(
            inner.right - at.right - px(sides.borderRightWidth)
          ),
          dotted: [
            below.borderBottomStyle,
            getComputedStyle(header).borderBottomStyle,
            sides.borderLeftStyle,
            closing ?? sides.borderRightStyle,
          ].every((style) => style === "dotted"),
        };
      });
    })
  );
  expect(cards.length).toBeGreaterThan(1);
  for (const card of cards) {
    expect({ ...card, top: Math.round(card.top) }).toEqual(enclosed);
  }
});
