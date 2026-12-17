import { expect, test } from "@playwright/test";
import { FIXTURE_NOW } from "../fixture-time";
import { guardFixtureRequests, records } from "./fixture-guards";

const SCHEDULED = /^Scheduled for /;
const SIGN_IN_HREF = /^\/sign-in\?redirect_url=/;
const SHARE_URL = /\/share\/fixture-share-token$/;
const EXPIRES = /^Expires in 7 days \(/;
const TEAMMATE_URL = /\/share\/teammate-share-token$/;

guardFixtureRequests();

const signedOut = (page: import("@playwright/test").Page) =>
  page.addInitScript(() => {
    window.fixtureConfig = { signedOut: true };
  });

test("guests see every channel and can leave named feedback", async ({
  page,
}) => {
  await signedOut(page);
  await page.goto("/share/fixture-share");

  await expect(
    page.getByRole("heading", { name: "Post preview" })
  ).toBeVisible();
  await expect(page.getByText("Shared by")).toContainText("Northwind Studio");
  await expect(page.getByText(SCHEDULED)).toBeVisible();
  await expect(page.getByText("Day one: the new composer.")).toBeVisible();

  await page.getByRole("tab", { name: "Northwind Studio" }).click();
  await expect(
    page.getByText("We're kicking off launch week on Monday")
  ).toBeVisible();

  const send = page.getByRole("button", { name: "Send feedback" });
  await page.getByLabel("Your feedback").fill("Add the date?");
  await expect(send).toBeDisabled();
  const emojiName = "😀".repeat(60);
  await page.getByLabel("Your name").fill(emojiName);
  await expect(page.getByLabel("Your name")).toHaveValue(emojiName);
  await page.getByLabel("Your feedback").fill("😀".repeat(2000));
  await expect(send).toBeEnabled();
  await page.getByLabel("Your feedback").fill("😀".repeat(2001));
  await expect(send).toBeDisabled();
  await page.getByLabel("Your feedback").fill("Add the date?");
  await page.getByLabel("Your name").fill("Alex");
  await send.click();
  const feedback = page.getByRole("complementary", { name: "Feedback" });
  await expect(feedback.getByText("Add the date?")).toBeVisible();
  await expect(feedback.getByText("Alex")).toBeVisible();
  await expect(page.getByLabel("Your feedback")).toHaveValue("");
});

test("previews isolate guest identity, links and appearance across agency changes", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const base = {
      revision: 1,
      logoUrl: null,
      darkLogoUrl: null,
      supportUrl: "https://support.example.test",
      termsUrl: null,
      privacyUrl: null,
    };
    window.fixtureConfig = {
      signedOut: true,
      shareBrands: {
        north: {
          ...base,
          id: "brand_n",
          publicSlug: "brand-111111111111111111111111",
          displayName: "North Studio with a long customer-facing name",
          accentColor: "#123456",
        },
        south: {
          ...base,
          id: "brand_s",
          publicSlug: "brand-222222222222222222222222",
          displayName: "South Studio",
          accentColor: "#aa4400",
        },
      },
    };
    localStorage.setItem("delulu:share-comment-name", "Legacy guest");
  });
  await page.goto("/share/north?brand=south");
  const name = page.getByLabel("Your name");
  await expect(name).toHaveValue("");
  await expect(
    page.getByRole("banner").getByRole("img", {
      name: "North Studio with a long customer-facing name",
    })
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Support" })).toHaveAttribute(
    "href",
    "https://support.example.test"
  );
  await expect(page.getByRole("banner")).toHaveCSS("--primary", "#123456");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth
    )
  ).toBe(true);
  await page.screenshot({
    path: test.info().outputPath("agency-review.png"),
    fullPage: true,
  });
  await name.fill("Sam");
  await page.getByLabel("Your feedback").fill("Ready");
  await page.getByRole("button", { name: "Send feedback" }).click();
  await expect(page.getByLabel("Your feedback")).toHaveValue("");
  await page.reload();
  await expect(name).toHaveValue("Sam");
  await page.getByLabel("Your feedback").fill("Private unsent note");
  await page.evaluate(() => {
    history.pushState(null, "", "/share/south");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  await expect(page).toHaveTitle("South Studio");
  await expect(name).toHaveValue("");
  await expect(page.getByLabel("Your feedback")).toHaveValue("");
  await expect(page.getByRole("banner")).toHaveCSS("--primary", "#aa4400");
  await page.evaluate(() => {
    if (window.fixtureConfig?.shareBrands) {
      window.fixtureConfig.shareBrands.south = null;
    }
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(
    page.getByRole("navigation", { name: "Brand information" })
  ).toHaveCount(0);
  await expect(page.getByText("South Studio")).toHaveCount(0);
  expect(
    (await records(page)).every((item) =>
      item.url.startsWith("/v1/public/shares/")
    )
  ).toBe(true);
});

test("share link failures explain what to do next", async ({ page }) => {
  await signedOut(page);
  for (const [token, heading] of [
    ["members", "Sign in to view this preview"],
    ["expired", "This link has expired"],
    ["missing", "Link not found"],
  ] as const) {
    await page.goto(`/share/${token}`);
    await expect(page.getByRole("heading", { name: heading })).toBeVisible();
  }
  await page.goto("/share/members");
  await expect(
    page.getByRole("link", { name: "Sign in to view" })
  ).toHaveAttribute("href", SIGN_IN_HREF);
});

test("signed-in outsiders are told the preview is members-only", async ({
  page,
}) => {
  await page.goto("/share/outsider");
  await expect(
    page.getByRole("heading", { name: "You don't have access" })
  ).toBeVisible();
});

test("members create, copy, restrict, and turn off a share link", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.addInitScript(() => {
    window.fixtureConfig = { samplePosts: true };
  });
  await page.goto("/posts");
  await page.getByRole("button", { name: "Post actions" }).first().click();
  await page.getByRole("menuitem", { name: "Share preview" }).click();

  const dialog = page.getByRole("dialog", { name: "Share preview" });
  await expect(
    dialog.getByRole("radio", { name: "Anyone with the link" })
  ).toBeChecked();
  await dialog.getByRole("button", { name: "Create and copy link" }).click();

  const link = dialog.getByRole("textbox", { name: "Share link" });
  await expect(link).toHaveValue(SHARE_URL);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(
    SHARE_URL
  );
  await expect(dialog.getByText(EXPIRES)).toBeVisible();

  await dialog.getByRole("radio", { name: "Workspace members only" }).click();
  await expect(
    dialog.getByRole("radio", { name: "Workspace members only" })
  ).toBeChecked();

  await dialog.getByRole("button", { name: "Turn off link" }).click();
  await expect(
    dialog.getByRole("button", { name: "Create and copy link" })
  ).toBeVisible();
});

const openShareDialog = async (page: import("@playwright/test").Page) => {
  await page.getByRole("button", { name: "Post actions" }).first().click();
  await page.getByRole("menuitem", { name: "Share preview" }).click();
  return page.getByRole("dialog", { name: "Share preview" });
};

test("copies and opens the same branded review URL without the original token", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const reviewUrl =
    "https://review.agency.test/review/r1." +
    "a".repeat(64) +
    ".share_link_123456789012." +
    "b".repeat(64);
  await page.addInitScript((url) => {
    window.fixtureConfig = { samplePosts: true, reviewUrl: url };
  }, reviewUrl);
  await page.goto("/posts");
  const dialog = await openShareDialog(page);
  await dialog.getByRole("button", { name: "Create and copy link" }).click();
  await expect(dialog.getByRole("textbox", { name: "Share link" })).toHaveValue(
    reviewUrl
  );
  await expect(
    dialog.getByRole("link", { name: "Open preview" })
  ).toHaveAttribute("href", reviewUrl);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    reviewUrl
  );
  await dialog.getByRole("radio", { name: "Workspace members only" }).click();
  await expect(
    dialog.getByRole("radio", { name: "Workspace members only" })
  ).toBeChecked();
  await expect(dialog.getByRole("textbox", { name: "Share link" })).toHaveValue(
    reviewUrl
  );
});
test("team workspaces default new links to members only", async ({ page }) => {
  await page.addInitScript(() => {
    window.fixtureConfig = {
      samplePosts: true,
      team: { role: "editor", publicShareLinks: true },
    };
  });
  await page.goto("/posts");
  const dialog = await openShareDialog(page);
  await expect(
    dialog.getByRole("radio", { name: "Workspace members only" })
  ).toBeChecked();
  await expect(
    dialog.getByRole("radio", { name: "Anyone with the link" })
  ).toBeEnabled();
});

test("admins can turn off public links for the whole workspace", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.fixtureConfig = {
      samplePosts: true,
      team: { role: "admin", publicShareLinks: true },
    };
  });
  await page.goto("/organization");
  const toggle = page.getByRole("switch", { name: "Allow public share links" });
  await expect(toggle).toBeChecked();
  await toggle.click();
  await expect(toggle).not.toBeChecked();

  await page.locator('a[href="/posts"]:visible').first().click();
  const dialog = await openShareDialog(page);
  const anyone = dialog.getByRole("radio", { name: "Anyone with the link" });
  await expect(anyone).toBeDisabled();
  await expect(
    dialog.getByText("Turned off by a workspace admin")
  ).toBeVisible();
  await expect(
    dialog.getByRole("radio", { name: "Workspace members only" })
  ).toBeChecked();
});

test("only owners and admins can change the sharing policy", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.fixtureConfig = {
      team: { role: "editor", publicShareLinks: true },
    };
  });
  await page.goto("/organization");
  await expect(
    page.getByRole("switch", { name: "Allow public share links" })
  ).toBeDisabled();
  await expect(
    page.getByText("Only workspace owners and admins can change this.")
  ).toBeVisible();
});

test("creating a link shows a teammate's existing link instead of copying it", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.fixtureConfig = {
      samplePosts: true,
      shareConflict: true,
      team: { role: "editor", publicShareLinks: true },
    };
  });
  await page.goto("/posts");
  const dialog = await openShareDialog(page);
  await expect(
    dialog.getByRole("radio", { name: "Workspace members only" })
  ).toBeChecked();
  await dialog.getByRole("button", { name: "Create and copy link" }).click();

  await expect(
    page.getByText("A teammate already shared this post")
  ).toBeVisible();
  await expect(dialog.getByRole("textbox", { name: "Share link" })).toHaveValue(
    TEAMMATE_URL
  );
  // The real settings are shown, not the ones this member picked.
  await expect(
    dialog.getByRole("radio", { name: "Anyone with the link" })
  ).toBeChecked();
});

test("guests are told when they are sending feedback too quickly", async ({
  page,
}) => {
  await signedOut(page);
  await page.goto("/share/busy");
  await page.getByLabel("Your name").fill("Alex");
  await page.getByLabel("Your feedback").fill("One more thing");
  await page.getByRole("button", { name: "Send feedback" }).click();
  await expect(page.getByRole("alert")).toHaveText(
    "You're sending feedback quickly. Wait a minute and try again."
  );
  await expect(page.getByLabel("Your feedback")).toHaveValue("One more thing");
});

async function openBrandedReview(page: import("@playwright/test").Page) {
  const token = "r1.share_link_123456789012." + "a".repeat(64);
  await page.addInitScript((alias) => {
    const brand = {
      id: "brand_n",
      publicSlug: "brand-111111111111111111111111",
      displayName: "North Studio",
      accentColor: "#123456",
      logoUrl: null,
      darkLogoUrl: null,
      privacyUrl: null,
      supportUrl: "https://support.example.test",
      termsUrl: null,
      revision: 1,
    };
    window.fixtureConfig = {
      signedOut: !sessionStorage.getItem("review-signed-in"),
      reviewMemberToken: alias,
      shareBrands: { [alias]: brand },
      publicBrands: [
        brand,
        {
          ...brand,
          id: "brand_s",
          publicSlug: "brand-222222222222222222222222",
          displayName: "South Studio",
        },
      ],
    };
  }, token);
  await page.goto("/share/" + token + "?redirect_url=https://unexpected.test");
  await expect(page.getByRole("img", { name: "North Studio" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Support" })).toBeVisible();
  await expect(page.getByText("Northwind Studio")).toHaveCount(0);
  await page.getByRole("button", { name: "Sign in to view" }).click();
  await expect(
    page.getByRole("heading", { name: "Sign in to North Studio" })
  ).toBeVisible();
  return token;
}

test("branded review stops offering sign-in at the deadline on tab restore", async ({
  page,
}) => {
  const token = await openBrandedReview(page);
  await page.clock.setFixedTime(
    new Date(Date.parse(FIXTURE_NOW) + 15 * 60 * 1000)
  );
  await page.evaluate(() => window.dispatchEvent(new Event("pageshow")));
  await expect(page.getByRole("alert")).toContainText("original review link");
  await expect(page.getByRole("link", { name: "Create account" })).toHaveCount(
    0
  );
  await expect(page.getByRole("img", { name: "North Studio" })).toBeVisible();
  const support = page.getByRole("link", { name: "Support" });
  await expect(support).toHaveAttribute("href", "https://support.example.test");
  await support.focus();
  await expect(support).toBeFocused();
  expect((await support.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  expect(
    await page.evaluate(() => JSON.stringify(sessionStorage))
  ).not.toContain(token);
  await page.screenshot({
    path: test.info().outputPath("expired-review.png"),
    fullPage: true,
  });
});

test("branded sign-in returns once to a private review without exposing its alias to auth", async ({
  page,
}) => {
  const token = await openBrandedReview(page);
  const auth = page.url();
  expect(auth).not.toContain(token);
  expect(auth).not.toContain("unexpected");
  await page.getByRole("link", { name: "Create account" }).click();
  await expect(
    page.getByRole("heading", { name: "Create an account with North Studio" })
  ).toBeVisible();
  await page.getByRole("link", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(auth);
  await page.goto(
    auth.replace("111111111111111111111111", "222222222222222222222222")
  );
  await expect(page.getByRole("alert")).toContainText("original review link");
  await expect(page.getByRole("img", { name: "South Studio" })).toBeVisible();
  await expect(page.getByText("North Studio")).toHaveCount(0);
  await page.evaluate(() => sessionStorage.setItem("review-signed-in", "yes"));
  await page.goto(auth);
  await expect(
    page.getByRole("heading", { name: "Post preview" })
  ).toBeVisible();
  expect(new URL(page.url()).pathname).toBe("/share/" + token);
  expect(
    await page.evaluate(() => JSON.stringify(sessionStorage))
  ).not.toContain(token);
  await page.goto(auth);
  await expect(page.getByRole("alert")).toContainText("original review link");
});
