import { expect, type Page, test } from "@playwright/test";
import { fixtureOrigin } from "../fixture-origin";

const WHO_CAN_REPLY = /Who can reply/;
const ADD_MEDIA = /^Add media/;

const twitterSettings = (page: Page) =>
  expect.poll(() =>
    page.evaluate(() =>
      (Reflect.get(window, "twitterSettings") as () => unknown)()
    )
  );

test.beforeEach(async ({ page }, info) => {
  await page.addInitScript(
    (theme) => localStorage.setItem("theme", theme),
    info.project.name === "mobile-dark" ? "dark" : "light"
  );
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === fixtureOrigin
      ? route.continue()
      : route.abort()
  );
});
test.afterEach(async ({ page }) => {
  expect(
    await page.evaluate(() => Reflect.get(window, "fixtureUnhandled") ?? [])
  ).toEqual([]);
});

interface Store {
  getState: () => {
    post: {
      content: { text: string }[];
      alternativeContent: {
        socialProvider: { socialId: string };
        content: { text: string }[];
      }[];
    };
    setPost: (update: (post: never) => unknown) => void;
    setSelectedSocialProviders: (providers: unknown[]) => void;
    selectedSocialProviders: unknown[];
  };
}

/** Opens the X composer fixture once its state is ready. */
const openComposer = async (page: Page) => {
  await page.goto("/__twitter");
  await expect(page.getByRole("group", { name: "X format" })).toBeVisible();
};

/** Attaches a ready video to the first post, as an upload would. */
const attachVideo = (page: Page) =>
  page.evaluate(() => {
    const store = Reflect.get(window, "composerStore") as Store;
    store.getState().setPost(((post: { content: { media: unknown[] }[] }) => ({
      ...post,
      content: post.content.map((item, index) =>
        index === 0
          ? { ...item, media: [{ mediaType: "VIDEO", url: "/clip.mp4" }] }
          : item
      ),
    })) as never);
  });

test("a quote stays visible and removable after a video is added", async ({
  page,
}) => {
  await openComposer(page);
  await page.getByRole("button", { name: "Quote a post" }).click();
  await page.getByLabel("Post to quote").fill("1234567890123456789");
  await attachVideo(page);
  await expect(page.getByLabel("Post to quote")).toHaveValue(
    "1234567890123456789"
  );
  await page.getByRole("button", { name: "Remove quote" }).click();
  await twitterSettings(page).toMatchObject({ quoteTweetId: "" });
  await page.getByRole("button", { name: "Quote a post" }).click();
  await expect(page.getByLabel("Post to quote")).toBeFocused();
});

test("an X-only Article keeps its title and shows media as the cover", async ({
  page,
}) => {
  await openComposer(page);
  await attachVideo(page);
  await page.getByRole("radio", { name: "Article" }).click();
  await page.getByLabel("Article title").fill("With a clip");
  await expect(
    page.getByRole("button", { name: "Remove media" })
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Add cover" })).toHaveCount(0);
  await twitterSettings(page).toMatchObject({
    format: "article",
    articleTitle: "With a clip",
  });
});

test("an Article sharing content with video platforms keeps its title", async ({
  page,
}) => {
  await openComposer(page);
  await page.evaluate(() => {
    const state = (Reflect.get(window, "composerStore") as Store).getState();
    state.setSelectedSocialProviders([
      ...state.selectedSocialProviders,
      {
        socialId: "connection_threads",
        socialType: "THREADS",
        name: "Threads",
      },
    ]);
  });
  await page.getByRole("radio", { name: "Article" }).click();
  await attachVideo(page);
  await page.getByLabel("Article title").fill("Shared clip");
  await twitterSettings(page).toMatchObject({ articleTitle: "Shared clip" });
});

test("an Article keeps the thread other channels still publish", async ({
  page,
}) => {
  await openComposer(page);
  await page.evaluate(() => {
    const state = (Reflect.get(window, "composerStore") as Store).getState();
    state.setSelectedSocialProviders([
      ...state.selectedSocialProviders,
      {
        socialId: "connection_threads",
        socialType: "THREADS",
        name: "Threads",
      },
    ]);
  });
  await page
    .getByRole("button", { name: "Add another post to thread" })
    .click();
  await page.getByLabel("Post 2", { exact: true }).fill("Second paragraph");
  await page.getByRole("radio", { name: "Article" }).click();

  const post = await page.evaluate(() => {
    const state = (Reflect.get(window, "composerStore") as Store).getState();
    return {
      shared: state.post.content.map((item) => item.text),
      custom: state.post.alternativeContent.map((item) => ({
        id: item.socialProvider.socialId,
        texts: item.content.map((segment) => segment.text),
      })),
      opened: Reflect.get(window, "openedChannel"),
    };
  });
  expect(post).toEqual({
    shared: ["My article body", "Second paragraph"],
    custom: [
      {
        id: "connection_twitter",
        texts: ["My article body\n\nSecond paragraph"],
      },
    ],
    opened: "connection_twitter",
  });
  await twitterSettings(page).toMatchObject({ format: "article" });
});

test("X replies keep the explicit parent separate from the reply audience", async ({
  page,
}, info) => {
  await openComposer(page);
  const add = page.getByRole("button", { name: "Reply to a post" });
  await add.focus();
  await add.press("Enter");
  const field = page.getByLabel("Post to reply to");
  await expect(field).toBeFocused();
  await twitterSettings(page).toMatchObject({ replyToTweetId: "" });
  await field.fill("https://evil.test/wiz/status/123");
  await expect(field).toHaveAttribute("aria-invalid", "true");
  const url = "https://x.com/wiz/status/1987654321098765432";
  await field.fill(url);
  await expect(
    page.getByText("Replying to post 1987654321098765432")
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Quote a post" })).toHaveCount(
    0
  );
  await twitterSettings(page).toMatchObject({
    replyToTweetId: url,
    replyRestriction: "everyone",
  });
  await page.screenshot({
    path: `../../.context/x-parent-${info.project.name}.png`,
  });
  const remove = page.getByRole("button", { name: "Remove reply target" });
  if (info.project.name === "mobile-dark") {
    expect((await remove.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  }
  await remove.click();
  await expect(field).toHaveCount(0);
  await twitterSettings(page).not.toHaveProperty("replyToTweetId", url);
  await add.click();
  await field.fill("123");
  await page.getByRole("radio", { name: "Article" }).click();
  await twitterSettings(page).not.toHaveProperty("replyToTweetId", "123");
  await expect(field).toHaveCount(0);
});

test("X quotes and reply audience are edited inline in the composer", async ({
  page,
}, info) => {
  await openComposer(page);
  await expect(page.getByLabel("Post to quote")).toHaveCount(0);
  await page.getByRole("button", { name: "Quote a post" }).click();
  const quote = page.getByLabel("Post to quote");
  await expect(quote).toBeFocused();
  await quote.fill("https://evil.test/post/123");
  await expect(page.getByText("isn't an X post link")).toBeVisible();
  await expect(quote).toHaveAttribute("aria-invalid", "true");
  await quote.fill("https://x.com/wiz/status/1234567890123456789");
  await expect(
    page.getByText("Quoting post 1234567890123456789")
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Quote a post" })).toHaveCount(
    0
  );

  await page.getByRole("button", { name: WHO_CAN_REPLY }).click();
  await page
    .getByRole("menuitemradio", { name: "Only accounts you mention can reply" })
    .click();
  await expect(
    page.getByRole("button", { name: WHO_CAN_REPLY })
  ).toHaveAccessibleName("Who can reply: Only accounts you mention can reply");
  await twitterSettings(page).toMatchObject({
    replyRestriction: "mentioned",
    quoteTweetId: "https://x.com/wiz/status/1234567890123456789",
  });
  if (info.project.name === "mobile-dark") {
    for (const name of ["Remove quote", "Who can reply"]) {
      const box = await page
        .getByRole("button", { name: new RegExp(name) })
        .boundingBox();
      expect(box?.height).toBeGreaterThanOrEqual(44);
    }
  }
  await page.screenshot({
    path: `../../.context/twitter-quote-${info.project.name}.png`,
  });

  await page.getByRole("button", { name: "Remove quote" }).click();
  await expect(quote).toHaveCount(0);
  await twitterSettings(page).toMatchObject({ quoteTweetId: "" });
  await expect(
    page.getByRole("button", { name: "Quote a post" })
  ).toBeVisible();
});

test("switching X to Article folds the thread into one titled body", async ({
  page,
}, info) => {
  await openComposer(page);
  await expect(page.getByLabel("Characters used")).toHaveText("15 / 280");
  await page
    .getByRole("button", { name: "Add another post to thread" })
    .click();
  await page.getByLabel("Post 2", { exact: true }).fill("Second paragraph");
  await page.getByRole("button", { name: "Quote a post" }).click();
  await page.getByLabel("Post to quote").fill("1234567890123456789");

  await page.getByRole("radio", { name: "Article" }).click();
  await expect(page.getByLabel("Post content", { exact: true })).toHaveValue(
    "My article body\n\nSecond paragraph"
  );
  await expect(page.getByLabel("Post 2", { exact: true })).toHaveCount(0);
  await expect(page.getByLabel("Characters used")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Add another post to thread" })
  ).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Quote a post" })).toHaveCount(
    0
  );
  await expect(page.getByLabel("Post to quote")).toHaveCount(0);
  await expect(page.getByRole("button", { name: WHO_CAN_REPLY })).toHaveCount(
    0
  );

  await page.getByLabel("Article title").fill("My native X Article");
  await twitterSettings(page).toMatchObject({
    format: "article",
    articleTitle: "My native X Article",
    quoteTweetId: "",
  });
  await expect(page.getByRole("button", { name: "Add cover" })).toBeVisible();
  await expect(page.getByRole("button", { name: ADD_MEDIA })).toHaveCount(0);
  const toggle = await page
    .getByRole("radio", { name: "Article" })
    .boundingBox();
  expect(toggle?.height).toBeGreaterThanOrEqual(
    info.project.name === "mobile-dark" ? 44 : 32
  );
  await page.screenshot({
    path: `../../.context/twitter-article-${info.project.name}.png`,
  });

  await page.getByRole("radio", { name: "Post" }).click();
  await expect(page.getByLabel("Article title")).toHaveCount(0);
  await expect(page.getByLabel("Characters used")).toBeVisible();
  await twitterSettings(page).toMatchObject({ format: "post" });
  await expect(page.getByRole("button", { name: "Add cover" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: ADD_MEDIA })).toBeVisible();
});

test("X poll edits preserve the audience and only commit valid choices", async ({
  page,
}, info) => {
  await openComposer(page);
  await page.getByRole("button", { name: WHO_CAN_REPLY }).click();
  await page
    .getByRole("menuitemradio", { name: "Verified accounts can reply" })
    .click();
  const add = page.getByRole("button", { name: "Add poll" });
  await add.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "X poll" });
  await dialog.getByLabel("Choice 1").fill("North");
  await dialog.getByLabel("Choice 2").fill("South");
  await dialog.getByRole("button", { name: "Add choice" }).click();
  const save = dialog.getByRole("button", { name: "Save poll" });
  await expect(save).toBeDisabled();
  await dialog.getByLabel("Choice 3").fill("East");
  const minutes = dialog.getByLabel("Duration in minutes");
  await minutes.fill("4");
  await expect(save).toBeDisabled();
  await minutes.fill("60");
  await expect(save).toBeEnabled();
  if (info.project.name === "mobile-dark") {
    expect((await save.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  }
  await page.screenshot({
    path: `../../.context/xpoll-${info.project.name}.png`,
  });
  await save.click();
  const poll = { options: ["North", "South", "East"], durationMinutes: 60 };
  await twitterSettings(page).toMatchObject({
    poll,
    replyRestriction: "verified",
  });
  await expect(page.getByRole("radio", { name: "Article" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Quote a post" })).toHaveCount(
    0
  );
  const edit = page.getByRole("button", { name: "Edit poll (3)" });
  await edit.click();
  await dialog.getByLabel("Choice 1").fill("Changed");
  await page.keyboard.press("Escape");
  await twitterSettings(page).toMatchObject({ poll });
  await edit.click();
  await dialog.getByRole("button", { name: "Remove poll" }).click();
  await expect(add).toBeVisible();
  await expect(page.getByRole("radio", { name: "Article" })).toBeEnabled();
  await page.getByRole("button", { name: WHO_CAN_REPLY }).click();
  await page
    .getByRole("menuitemradio", { name: "Only subscribers can reply" })
    .click();
  await twitterSettings(page).toMatchObject({
    replyRestriction: "subscribers",
  });
});
