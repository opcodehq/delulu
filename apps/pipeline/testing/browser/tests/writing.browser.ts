// biome-ignore-all lint/performance/useTopLevelRegex: patterns read best beside the assertion
import { expect, test } from "./support.ts";

test("captures an idea and writes a script that survives a reload", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Board" })).toBeVisible();

  await page.keyboard.press("c");
  await page.getByLabel("Title").fill("Hooks that work");
  await page.keyboard.press("Enter");
  const panel = page.getByRole("complementary", { name: "Content" });
  await expect(panel.getByLabel("Title")).toHaveValue("Hooks that work");

  const script = panel.getByRole("textbox", { name: "Script", exact: true });
  await script.click();
  await page.keyboard.type("/heading 2");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Opening");
  await page.keyboard.press("Enter");
  await page.keyboard.type("[TO CAMERA] Stop scrolling.");
  await panel
    .getByLabel("Positioning")
    .fill("New creators who freeze on camera");
  await expect(panel.getByRole("status")).toHaveText("Saved");

  await page.reload();
  await expect(script.getByRole("heading", { name: "Opening" })).toBeVisible();
  await expect(panel.getByLabel("Positioning")).toHaveValue(
    "New creators who freeze on camera"
  );
  // The agent reads back plain Markdown, without editor escapes.
  await panel.getByRole("button", { name: "Copy script" }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    "## Opening\n\n[TO CAMERA] Stop scrolling."
  );
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
});

test("keeps writing through a dropped connection", async ({ page, owner }) => {
  const { id } = await owner.add({ title: "Offline draft" });
  await page.goto(`/content/${id}`);
  const script = page.getByRole("textbox", { name: "Script", exact: true });
  await script.click();
  await page.route(`**/api/content/${id}`, (route) =>
    route.request().method() === "PATCH" ? route.abort() : route.fallback()
  );
  await page.keyboard.type("Do not lose this");
  await expect(page.getByRole("status").first()).toHaveText(
    "Not saved yet. Retrying"
  );
  await page.unroute(`**/api/content/${id}`);
  await expect(page.getByRole("status").first()).toHaveText("Saved");
  expect((await owner.read(id)).script).toBe("Do not lose this");
});

test("asks before choosing between your edit and the agent's", async ({
  page,
  owner,
}) => {
  const agent = await owner.agent("Conflict bot");
  const { id, version } = await owner.add({
    title: "Shared draft",
    script: "First version",
  });
  await page.goto(`/content/${id}`);
  const script = page.getByRole("textbox", { name: "Script", exact: true });
  await expect(script).toHaveText("First version");
  await agent("update_content", {
    id,
    script: "Agent version",
    expectedVersion: version,
  });
  await script.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("My version");
  await expect(page.getByRole("alert")).toContainText("changed somewhere else");
  expect((await owner.read(id)).script).toBe("Agent version");
  await page.getByRole("button", { name: "Keep mine" }).click();
  await expect(page.getByRole("alert")).toBeHidden();
  await expect
    .poll(async () => (await owner.read(id)).script)
    .toBe("My version");
});

test("opens scripts it could damage as Markdown source", async ({
  page,
  owner,
}) => {
  const source = "---\ntone: dry\n---\n\n<!-- cut here -->\nLine";
  const { id } = await owner.add({ title: "Has HTML", script: source });
  await page.goto(`/content/${id}`);
  await expect(page.getByLabel("Script Markdown")).toHaveValue(source);
  await expect(
    page.getByRole("button", { name: "Markdown", exact: true })
  ).toBeDisabled();
});

test("writes reference docs", async ({ page, owner }) => {
  await owner.add({ title: "Anything" });
  await page.goto("/");
  await page.getByRole("button", { name: "New doc" }).click();
  await expect(page).toHaveURL(/\/docs\//);
  await page.getByLabel("Title").fill("Brand voice");
  await page.getByRole("textbox", { name: "Doc", exact: true }).click();
  await page.keyboard.type("Plain words.");
  await expect(page.getByRole("status").first()).toHaveText("Saved");
  await expect(
    page.getByRole("link", { name: "Brand voice" }).first()
  ).toBeVisible();
  await page.reload();
  await expect(page.getByText("Plain words.")).toBeVisible();
});

test("opens a linked image as Markdown so the link survives", async ({
  page,
  owner,
}) => {
  const image = "[![Cover](/icon.svg)](https://example.com/a)";
  const { id } = await owner.add({ title: "Linked cover", script: image });
  await page.goto(`/content/${id}`);
  const source = page.getByRole("textbox", { name: "Script Markdown" });
  await expect(source).toHaveValue(image);
  await source.press("Control+End");
  await page.keyboard.type(" more");
  await expect(page.getByRole("status")).toHaveText("Saved");
  await expect
    .poll(async () => (await owner.read(id)).script)
    .toBe(`${image} more`);
});

test("keeps a new tag when another property changes right after", async ({
  page,
  owner,
}) => {
  const { id } = await owner.add({ title: "Quick edits", tags: ["first"] });
  // The first save stays open until every edit has been made.
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(`**/api/content/${id}`, async (route) => {
    if (route.request().method() === "PATCH") {
      await released;
    }
    await route.fallback();
  });
  await page.goto(`/content/${id}`);
  const tag = page.getByLabel("Add a tag");
  const firstSave = page.waitForRequest(
    (request) => request.method() === "PATCH"
  );
  await tag.fill("second");
  await tag.press("Enter");
  await firstSave;
  await page.getByRole("button", { name: /^Format/ }).click();
  await page.getByRole("menuitemradio", { name: "Carousel" }).click();
  await tag.fill("third");
  await tag.press("Enter");
  await expect(
    page.getByRole("button", { name: "Remove tag third" })
  ).toBeVisible();
  release();
  await expect
    .poll(async () => {
      const { tags, format } = await owner.read(id);
      return { tags, format };
    })
    .toEqual({ tags: ["first", "second", "third"], format: "carousel" });
});
