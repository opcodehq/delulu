import { expect, type Page, test } from "@playwright/test";
import { guardFixtureRequests, records } from "./fixture-guards";

const ADD_VIDEO = /^Add a video\./;
const GOES_OUT = /^Goes out /;
const CUSTOM_THREAD = /Custom announcement|Follow-up details/;
const CUSTOMIZE = /Customize/;

guardFixtureRequests();

const chip = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });

/** The settings rail is inline on desktop and a sheet on small screens. */
async function postSettings(page: Page) {
  const open = page.getByRole("button", { name: "Open post settings" });
  if (await open.isVisible()) {
    await open.click();
    return page.getByRole("dialog", { name: "Post settings" });
  }
  return page.getByRole("complementary", { name: "Post settings" });
}

test("a long X Article is ready once it has a title and body", async ({
  page,
}) => {
  await page.goto("/post?accounts");
  await chip(page, "swaraj").first().click();
  await page.getByRole("radio", { name: "Article" }).click();
  await page.getByLabel("Article title").fill("Field notes");
  await page
    .getByRole("textbox", { name: "Post content", exact: true })
    .fill("A longer body. ".repeat(40));
  const settings = await postSettings(page);
  await expect(
    settings.getByText("Ready to publish", { exact: true })
  ).toBeVisible();
});

test("composer explains what each channel needs before publishing", async ({
  page,
}) => {
  await page.goto("/post?accounts");
  await expect(page.getByRole("heading", { name: "Channels" })).toContainText(
    "0 of 5"
  );

  await chip(page, "Swaraj Human").click();
  await expect(chip(page, "Swaraj Human")).toHaveAttribute(
    "aria-pressed",
    "true"
  );
  await expect(page.getByRole("button", { name: ADD_VIDEO })).toBeVisible();

  let settings = await postSettings(page);
  await expect(settings.getByText("Swaraj Human: Add a video")).toBeVisible();
  await settings.getByRole("button", { name: "Swaraj Human options" }).click();
  await expect(page.getByRole("combobox", { name: "Visibility" })).toHaveText(
    "Public"
  );
  const visibility = page.getByRole("combobox", { name: "Visibility" });
  await visibility.click();
  await page.getByRole("option", { name: "Private", exact: true }).click();
  await expect(visibility).toHaveText("Private");
  const disclosure = page.getByRole("switch", {
    name: "Altered or synthetic content",
  });
  await expect(disclosure).not.toBeChecked();
  const placement = page.getByRole("combobox", {
    name: "Paid product placement",
  });
  await expect(placement).toHaveText("Unspecified");
  await placement.click();
  await page.getByRole("option", { name: "Yes", exact: true }).click();
  await disclosure.click();
  await expect(disclosure).toBeChecked();
  await page.keyboard.press("Escape");
  await settings.getByRole("button", { name: "Swaraj Human options" }).click();
  await expect(disclosure).toBeChecked();
  await expect(visibility).toHaveText("Private");
  await expect(placement).toHaveText("Yes");
  await placement.press("Enter");
  await page.getByRole("option", { name: "No", exact: true }).click();
  await expect(placement).toHaveText("No");
  await placement.click();
  await page.getByRole("option", { name: "Unspecified" }).click();
  await expect(placement).toHaveText("Unspecified");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("combobox", { name: "Visibility" })).toBeHidden();
  const sheet = page.getByRole("dialog", { name: "Post settings" });
  if (await sheet.isVisible()) {
    await sheet.getByRole("button", { name: "Close" }).click();
    await expect(sheet).toBeHidden();
  }

  await chip(page, "Swaraj Human").click();
  await chip(page, "Swaraj Bachu").click();
  await page
    .getByRole("textbox", { name: "Post content" })
    .fill("Shipping the new composer today.");

  settings = await postSettings(page);
  await expect(settings.getByText("Ready to publish")).toBeVisible();
  await settings.getByRole("radio", { name: "Schedule" }).click();
  await expect(settings.getByText(GOES_OUT)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "Schedule post" })
  ).toBeEnabled();

  settings = await postSettings(page);
  await settings.getByRole("radio", { name: "Post now" }).click();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "Publish post" })
  ).toBeEnabled();
});

test("customizing a channel opens its own clearly labelled version", async ({
  page,
}) => {
  await page.goto("/post?accounts");
  await chip(page, "Swaraj Bachu").click();
  await chip(page, "swaraj").first().click();
  await page
    .getByRole("textbox", { name: "Post content" })
    .fill("Shared announcement");

  await page.getByRole("button", { name: CUSTOMIZE }).click();
  await page
    .getByRole("menuitemcheckbox", { name: "swaraj", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await page.getByRole("tab", { name: "swaraj", exact: true }).click();

  await expect(
    page.getByText(
      "Custom version for swaraj. Edits here don’t change the other channels."
    )
  ).toBeVisible();
  await expect(
    page.getByRole("tabpanel").getByRole("textbox", { name: "Post content" })
  ).toHaveValue("Shared announcement");
});

test("preview follows the selected account and its ordered thread", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.fixtureConfig = { pagedAccounts: true };
  });
  await page.goto("/post");
  await chip(page, "X profile 0").click();
  await chip(page, "X profile 1").click();
  await page
    .getByRole("textbox", { name: "Post content" })
    .fill("Shared announcement");
  await page.getByRole("button", { name: CUSTOMIZE }).click();
  await page
    .getByRole("menuitemcheckbox", { name: "X profile 1", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await page.getByRole("tab", { name: "X profile 1", exact: true }).click();
  const editor = page.getByRole("tabpanel");
  await editor
    .getByRole("textbox", { name: "Post content" })
    .fill("Custom announcement");
  await editor
    .getByRole("button", { name: "Add another post to thread" })
    .click();
  await editor.getByLabel("Post 2", { exact: true }).fill("Follow-up details");
  const settings = await postSettings(page);
  const open = settings.getByRole("button", { name: "Preview post" });
  const mobile = await open.isVisible();
  if (mobile) {
    await open.click();
  }
  const preview = mobile
    ? page.getByRole("dialog", { name: "Post preview" })
    : settings;
  const connectionReads = async () =>
    (await records(page)).filter((r) => r.url.includes("/connections?")).length;
  const select = async (name: string) => {
    const button = preview.getByRole("button", { name, exact: true });
    if (mobile) {
      expect((await button.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    }
    await button.focus();
    await button.press("Enter");
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await expect(button).toBeFocused();
  };
  await expect(
    preview.getByText("Shared announcement", { exact: true })
  ).toBeVisible();
  const before = await connectionReads();
  await select("X profile 1");
  await expect(
    preview.getByText("Shared announcement", { exact: true })
  ).toHaveCount(0);
  await expect(
    preview.getByText("@account1 · 2h", { exact: true })
  ).toHaveCount(2);
  await expect(
    preview.locator("p").filter({ hasText: CUSTOM_THREAD })
  ).toHaveText(["Custom announcement", "Follow-up details"]);
  await page.screenshot({ path: test.info().outputPath("account-thread.png") });
  await select("X profile 0");
  await expect(
    preview.getByText("Shared announcement", { exact: true })
  ).toBeVisible();
  await expect(
    preview.getByText("Follow-up details", { exact: true })
  ).toHaveCount(0);
  expect(await connectionReads()).toBe(before);
});

async function choosePhoto(page: Page) {
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jp1sAAAAASUVORK5CYII=",
    "base64"
  );
  await page
    .locator('input[type="file"]')
    .first()
    .setInputFiles({ name: "photo.png", mimeType: "image/png", buffer: png });
  return png;
}

async function uploadPhoto(page: Page) {
  const png = await choosePhoto(page);
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.fixtureConfig?.mediaUploadWrites?.map((w) => w.stage)
      )
    )
    .toEqual(["prepare", "put", "complete"]);
  return png;
}

test("Instagram flags an oversized caption and accepts a corrected photo post", async ({
  page,
}) => {
  await page.goto("/post?accounts");
  await chip(page, "Swaraj").click();
  const caption = page.getByRole("textbox", { name: "Post content" });
  await caption.fill("a".repeat(2201));
  await uploadPhoto(page);
  const settings = await postSettings(page);
  await expect(
    settings.getByText(
      "Swaraj: Caption exceeds Instagram's 2200 character limit"
    )
  ).toBeVisible();
  await page.screenshot({
    path: test.info().outputPath("instagram-caption.png"),
  });
  const sheet = page.getByRole("dialog", { name: "Post settings" });
  if (await sheet.isVisible()) {
    await sheet.getByRole("button", { name: "Close" }).click();
    await expect(sheet).toBeHidden();
  }
  await caption.fill("The exhibition opens today");
  await expect(
    (await postSettings(page)).getByText("Ready to publish")
  ).toBeVisible();
});

test("local drafts follow the selected workspace across reloads", async ({
  page,
}) => {
  const content = page.getByRole("textbox", {
    name: "Post content",
    exact: true,
  });
  const switchTo = async (workspace: string) => {
    await page.evaluate(
      (id) => localStorage.setItem("delulu.workspaceId", id),
      workspace
    );
    await page.reload();
  };
  await page.goto("/post?accounts");
  await content.fill("Workspace A unreleased announcement");
  await page.reload();
  await expect(content).toHaveValue("Workspace A unreleased announcement");
  await switchTo("workspace_b");
  await expect(content).toHaveValue("");
  await content.fill("Workspace B independent announcement");
  await switchTo("workspace_a");
  await expect(content).toHaveValue("Workspace A unreleased announcement");
  await switchTo("workspace_b");
  await expect(content).toHaveValue("Workspace B independent announcement");
});

test("overlapping uploads keep save and publish locked until the last batch settles", async ({
  page,
}) => {
  await page.goto("/post?accounts");
  await chip(page, "Swaraj Bachu").click();
  const save = chip(page, "Save draft");
  const publish = chip(page, "Publish post");
  await expect(publish).toBeEnabled();
  const release = await page.evaluateHandle(() => {
    const fetch = window.fetch;
    let resolve!: () => void;
    const promise = new Promise<void>((resume) => {
      resolve = resume;
    });
    window.fetch = async (url, init) => {
      if (
        url === "https://fixture.local/objects/opaque-upload" &&
        init?.method === "PUT"
      ) {
        window.fetch = fetch;
        await promise;
        return new Response(null, { status: 503 });
      }
      return fetch(url, init);
    };
    return resolve;
  });
  await choosePhoto(page);
  await expect(save).toBeDisabled();
  await choosePhoto(page);
  const persisted = page.locator('img[alt="Preview"][src^="data:image/png"]');
  await expect(persisted).toHaveCount(1);
  await expect(save).toBeDisabled();
  await expect(publish).toBeDisabled();
  await release.evaluate((resume) => resume());
  await expect(save).toBeEnabled();
  await expect(publish).toBeEnabled();
  await expect(persisted).toHaveCount(1);
  await expect(chip(page, "Remove media")).toHaveCount(1);
});

test("media uploads declare their exact size and forward the single-write capability", async ({
  page,
}) => {
  await page.goto("/post?accounts");
  await chip(page, "Swaraj Bachu").click();
  await expect(chip(page, "Swaraj Bachu")).toHaveAttribute(
    "aria-pressed",
    "true"
  );
  // Watch the entire transition. The outgoing preview can disappear
  // before Playwright checks the completed upload.
  const peakControls = await page.evaluateHandle(() => {
    let peak = 0;
    const observer = new MutationObserver(() => {
      peak = Math.max(
        peak,
        document.querySelectorAll('button[aria-label="Remove media"]').length
      );
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      return peak;
    };
  });
  const png = await uploadPhoto(page);
  const writes = await page.evaluate(
    () => window.fixtureConfig!.mediaUploadWrites!
  );
  expect(writes[0]!.payload).toEqual([
    {
      filename: "photo.png",
      contentType: "image/png",
      sizeBytes: png.byteLength,
    },
  ]);
  expect(writes[1]!.headers).toEqual({
    "content-type": "image/png",
    "if-none-match": "*",
  });
  await expect(
    page.locator('img[alt="Preview"][src^="data:image/png"]')
  ).toHaveCount(1);
  expect(await peakControls.evaluate((read) => read())).toBe(1);
  expect(writes[1]!.size).toBe(png.byteLength);
  expect(writes[2]!.payload).toEqual([{ mediaId: "media_123456789012" }]);
  const removeMedia = page
    .getByRole("region", { name: "Post content", exact: true })
    .getByRole("button", { name: "Remove media", exact: true });
  await expect(removeMedia).toHaveCount(1);
  await expect(removeMedia).toBeVisible();
});

test("Facebook Page link validates credentials and survives reopening", async ({
  page,
}) => {
  await page.goto("/post?accounts&facebook");
  await chip(page, "Example Page").click();
  const settings = await postSettings(page);
  const options = settings.getByRole("button", {
    name: "Example Page options",
  });
  await options.click();
  const link = page.getByLabel("Page link", { exact: true });
  await link.fill("https://user:pass@example.test");
  await expect(
    page.getByText("Enter an HTTP or HTTPS link without credentials.")
  ).toBeVisible();
  await link.fill("https://example.test/product");
  await page.keyboard.press("Escape");
  await options.click();
  await expect(link).toHaveValue("https://example.test/product");
});

test("Instagram requires a single video for Reel controls", async ({
  page,
}) => {
  await page.goto("/post?accounts");
  await chip(page, "Swaraj").click();
  const settings = await postSettings(page);
  await settings.getByRole("button", { name: "Swaraj options" }).click();
  const feed = page.getByRole("switch", { name: "Share Reel to feed" });
  await expect(feed).toBeChecked();
  await expect(feed).toBeDisabled();
  const story = page.getByRole("switch", { name: "Publish as Story only" });
  await story.click();
  await expect(feed).not.toBeChecked();
  await expect(story).toBeChecked();
  await story.click();
  await expect(feed).toBeChecked();
  await expect(page.getByRole("switch", { name: "Trial Reel" })).toBeDisabled();
});

test("Facebook Story mode persists on reopening and never silently discards a Page link", async ({
  page,
}) => {
  await page.goto("/post?accounts&facebook");
  await chip(page, "Example Page").click();
  const settings = await postSettings(page);
  const options = settings.getByRole("button", {
    name: "Example Page options",
  });
  await options.click();
  const link = page.getByLabel("Page link", { exact: true });
  await link.fill("https://example.test/launch");
  const story = page.getByRole("switch", { name: "Publish as Story only" });
  await story.click();
  await expect(
    page.getByText("Remove the Page link for a Facebook Story", { exact: true })
  ).toBeVisible();
  await expect(link).toHaveValue("https://example.test/launch");
  await link.fill("");
  await expect(link).toHaveCount(0);
  await page.keyboard.press("Escape");
  await options.click();
  await expect(story).toBeChecked();
  await expect(
    page.getByText("Use one image or video for a Facebook Story", {
      exact: true,
    })
  ).toBeVisible();
  await story.click();
  await expect(link).toBeVisible();
});

test("Bluesky counts visible characters and reports the separate byte limit", async ({
  page,
}) => {
  await page.goto("/post?accounts&bluesky");
  await chip(page, "Example Sky").click();
  const input = page.getByRole("textbox", { name: "Post content" });
  const counter = page.getByLabel("Characters used");
  await input.fill("🌱".repeat(300));
  await expect(counter).toHaveText("300 / 300");
  await input.fill("🌱".repeat(301));
  await expect(counter).toHaveText("301 / 300");
  await input.fill("a" + "\u0301".repeat(1500));
  await expect(counter).toHaveText("1 / 300");
  const settings = await postSettings(page);
  await expect(
    settings.getByText("Example Sky: Bluesky text exceeds 3000 UTF-8 bytes", {
      exact: true,
    })
  ).toBeVisible();
});

test("Bluesky languages validate duplicates, survive reopening and clear", async ({
  page,
}) => {
  await page.goto("/post?accounts&bluesky");
  await chip(page, "Example Sky").click();
  const settings = await postSettings(page);
  const options = settings.getByRole("button", { name: "Example Sky options" });
  await options.click();
  const field = page.getByLabel("Post languages", { exact: true });
  await field.fill("en, EN");
  await expect(
    page.getByText("Enter distinct language tags such as en, hi or pt-BR.", {
      exact: true,
    })
  ).toBeVisible();
  await field.fill("en,hi,pt-BR");
  await expect(field).toHaveAttribute("aria-invalid", "false");
  await page.keyboard.press("Escape");
  await expect(field).toHaveCount(0);
  await options.click();
  await expect(field).toHaveValue("en, hi, pt-BR");
  await field.clear();
  await page.keyboard.press("Escape");
  await expect(field).toHaveCount(0);
  await options.click();
  await expect(field).toHaveValue("");
});

test("Threads reply audience and first-post options validate, persist and clear", async ({
  page,
}) => {
  await page.goto("/post?accounts&threads");
  await chip(page, "Example Threads").click();
  const settings = await postSettings(page);
  const options = settings.getByRole("button", {
    name: "Example Threads options",
  });
  await options.click();
  const reply = page.getByLabel("Who can reply");
  const topic = page.getByLabel("Topic for first post");
  const link = page.getByLabel("Preview link for first post");
  await expect(reply).toHaveValue("everyone");
  await reply.selectOption("following");
  await topic.fill("Art & design");
  await expect(topic).toHaveAttribute("aria-invalid", "true");
  await topic.fill("Street photography");
  await link.fill("https://secret@example.com");
  await expect(link).toHaveAttribute("aria-invalid", "true");
  await link.fill("https://example.com/exhibit");
  await expect(link).toHaveAttribute("aria-invalid", "false");
  await page.keyboard.press("Escape");
  await expect(topic).toHaveCount(0);
  await options.click();
  await expect(reply).toHaveValue("following");
  await expect(topic).toHaveValue("Street photography");
  await expect(link).toHaveValue("https://example.com/exhibit");
  await topic.clear();
  await link.clear();
  await page.keyboard.press("Escape");
  await expect(topic).toHaveCount(0);
  await options.click();
  await expect(link).toHaveValue("");
  await expect(topic).toHaveValue("");
  await expect(reply).toHaveValue("following");
});

test("a photo remains removable after switching the post to YouTube", async ({
  page,
}) => {
  await page.goto("/post?accounts");
  await chip(page, "Swaraj Bachu").click();
  await uploadPhoto(page);
  const remove = page.getByRole("button", {
    name: "Remove media",
    exact: true,
  });
  await expect(remove).toBeVisible();
  await chip(page, "Swaraj Human").click();
  await page.getByTitle("LinkedIn · @swarajbachu", { exact: true }).click();
  await remove.click();
  await expect(
    page.getByRole("textbox", { name: "Title", exact: true })
  ).toBeVisible();
  await expect(page.locator('input[type="file"]').first()).toHaveAttribute(
    "accept",
    "video/mp4,video/quicktime,video/webm"
  );
});

test("YouTube title and description count emoji once", async ({ page }) => {
  await page.goto("/post?accounts");
  await chip(page, "Swaraj Human").click();
  const title = page.getByRole("textbox", { name: "Title", exact: true });
  const description = page.getByRole("textbox", {
    name: "Description",
    exact: true,
  });
  await expect(page.locator('input[type="file"]').first()).toHaveAttribute(
    "accept",
    "video/mp4,video/quicktime,video/webm"
  );
  await expect(
    page.getByText(
      "Shorts can be square or vertical and up to 3 minutes long.",
      { exact: true }
    )
  ).toBeVisible();
  const fullTitle = "🚀".repeat(100);
  await title.fill(fullTitle);
  await expect(title).toHaveValue(fullTitle);
  await title.press("End");
  await title.press("x");
  await expect(title).toHaveValue(fullTitle);
  const caption = "x".repeat(4999) + "🚀";
  await description.fill(caption);
  await expect(description).toHaveValue(caption);
  await description.press("End");
  await description.press("x");
  await expect(description).toHaveValue(caption);
  await title.fill("Launch day");
  await expect(title).toHaveValue("Launch day");
  await page.screenshot({ path: test.info().outputPath("youtube-title.png") });
});

test("YouTube category discovery preserves an explicit choice until it is cleared", async ({
  page,
}) => {
  await page.goto("/post?accounts");
  await chip(page, "Swaraj Human").click();
  const settings = await postSettings(page);
  const options = settings.getByRole("button", {
    name: "Swaraj Human options",
  });
  await options.click();
  const country = page.getByLabel("Category country", { exact: true });
  const category = page.getByLabel("Video category", { exact: true });
  await expect(category).toHaveValue("");
  await country.fill("us");
  await category.selectOption({ label: "Education" });
  await expect(category).toHaveValue("27");
  await page.keyboard.press("Escape");
  await expect(country).toHaveCount(0);
  await options.click();
  await expect(country).toHaveValue("US");
  await expect(category).toHaveValue("27");
  await country.fill("IN");
  await expect(
    page.getByText("No assignable categories in this country.")
  ).toBeVisible();
  await expect(category).toHaveValue("saved");
  await country.fill("ZZ");
  await expect(
    page.getByRole("button", { name: "Retry categories" })
  ).toBeVisible();
  await expect(category).toHaveValue("saved");
  await category.selectOption("");
  await page.keyboard.press("Escape");
  await expect(country).toHaveCount(0);
  await options.click();
  await expect(country).toHaveValue("");
  await expect(category).toHaveValue("");
});

test("Bluesky quotes and replies require a preview and retain a saved choice on lookup failure", async ({
  page,
}) => {
  await page.goto("/post?accounts&bluesky");
  await chip(page, "Example Sky").click();
  const settings = await postSettings(page);
  const options = settings.getByRole("button", { name: "Example Sky options" });
  await options.click();
  const field = page.getByLabel("Bluesky post link", { exact: true });
  const preview = page.getByRole("button", { name: "Preview Bluesky post" });
  const url = "https://bsky.app/profile/author.example/post/";
  await field.fill("https://example.com/profile/author.example/post/test");
  await expect(preview).toBeDisabled();
  await field.fill(url + "test?share=1");
  await preview.click();
  await expect(page.getByText("Summer in the mountains")).toBeVisible();
  await page.getByRole("button", { name: "Quote post", exact: true }).click();
  await expect(page.getByText("Quoting", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(field).toHaveCount(0);
  await options.click();
  await expect(page.getByText("Quoting", { exact: true })).toBeVisible();
  await field.fill(url + "missing");
  await preview.click();
  await expect(
    page.getByText(
      "Couldn’t load this public post. Check the link and try again."
    )
  ).toBeVisible();
  await expect(page.getByText("Quoting", { exact: true })).toBeVisible();
  await field.fill(url + "test");
  await preview.click();
  await page
    .getByRole("button", { name: "Reply to post", exact: true })
    .click();
  await expect(page.getByText("Replying to", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Remove reference" }).click();
  await expect(page.getByText("Replying to", { exact: true })).toHaveCount(0);
});

test("Bluesky link cards validate, reopen and clear", async ({ page }) => {
  await page.goto("/post?accounts&bluesky");
  await chip(page, "Example Sky").click();
  const settings = await postSettings(page);
  const options = settings.getByRole("button", { name: "Example Sky options" });
  await options.click();
  await page.getByRole("button", { name: "Add link card" }).click();
  const field = page.getByLabel("Card URL", { exact: true });
  await field.fill("https://user@example.test");
  await expect(page.getByRole("alert")).toContainText(
    "Enter a Bluesky card URL"
  );
  await page.keyboard.press("Escape");
  await expect(field).toHaveCount(0);
  await expect(
    settings.getByText("Example Sky: Enter a Bluesky card URL")
  ).toBeVisible();
  await options.click();
  const url = "https://example.test/story";
  await field.fill(url);
  await page.getByLabel("Card title").fill("Read more");
  await page.getByLabel("Card description (optional)").fill("Story summary");
  await page.keyboard.press("Escape");
  await expect(field).toHaveCount(0);
  await options.click();
  await expect(page.getByRole("link", { name: url })).toHaveAttribute(
    "href",
    url
  );
  await expect(page.getByText("Story summary", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Remove link card" }).click();
  await expect(field).toHaveCount(0);
  await expect(page.getByRole("link", { name: url })).toHaveCount(0);
});

test("a saved Trial Reel without its video can be corrected explicitly", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.fixtureConfig = {
      connections: true,
      revisionPost: "scheduled",
      trialReelDraft: true,
    };
  });
  await page.goto("/post/post_fixture0001");
  await expect(page.getByRole("textbox", { name: "Post content" })).toHaveValue(
    "New draft caption"
  );
  const settings = await postSettings(page);
  const options = settings.getByRole("button", { name: "Swaraj options" });
  await options.click();
  const trial = page.getByRole("switch", { name: "Trial Reel" });
  await expect(trial).toBeChecked();
  await expect(trial).toBeEnabled();
  await trial.click();
  await expect(trial).not.toBeChecked();
  await expect(trial).toBeDisabled();
});

for (const [account, message] of [
  ["Example Page", "Each Facebook attachment must be an image or video"],
  ["Example Threads", "Threads does not support documents"],
] as const) {
  test(`${account} cannot publish a LinkedIn document`, async ({ page }) => {
    await page.addInitScript((account) => {
      window.fixtureConfig = {
        connections: true,
        facebookPage: account === "Example Page",
        threadsPost: account === "Example Threads",
        linkedinPost: "member",
        revisionPost: "scheduled",
      };
    }, account);
    await page.goto("/post/post_fixture0001");
    await expect(
      page.getByRole("textbox", { name: "Post content" })
    ).toHaveValue("New draft caption");
    await chip(page, account).click();
    const settings = await postSettings(page);
    await expect(
      settings.getByText(account + ": " + message, { exact: true })
    ).toBeVisible();
  });
}

test("Farcaster counts bytes and saves or clears the selected channel", async ({
  page,
}) => {
  await page.goto("/post?accounts&farcaster");
  await chip(page, "Example Cast").click();
  const input = page.getByRole("textbox", { name: "Post content" });
  const counter = page.getByLabel("Farcaster bytes used");
  await input.fill("🌱".repeat(80));
  await expect(counter).toHaveText("320 / 320 bytes");
  await input.fill("🌱".repeat(81));
  await expect(counter).toHaveText("324 / 320 bytes");
  const settings = await postSettings(page);
  await expect(
    settings.getByText("Example Cast: Farcaster text exceeds 320 UTF-8 bytes", {
      exact: true,
    })
  ).toBeVisible();
  const options = settings.getByRole("button", {
    name: "Example Cast options",
  });
  await options.click();
  const field = page.getByLabel("Farcaster channel ID", { exact: true });
  await field.fill("garden");
  await page.keyboard.press("Escape");
  await options.click();
  await expect(field).toHaveValue("garden");
  await field.fill("");
  await page.keyboard.press("Escape");
  await options.click();
  await expect(field).toHaveValue("");
});
