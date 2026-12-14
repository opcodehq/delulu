import { expect, type Page, test } from "@playwright/test";
import { guardFixtureRequests } from "./fixture-guards";

guardFixtureRequests();

for (const accountType of ["member", "organization"] as const) {
  test(`LinkedIn ${accountType} preserves a restricted audience until explicitly changed`, async ({
    page,
  }) => {
    await page.addInitScript((linkedinPost) => {
      window.fixtureConfig = {
        revisionPost: "scheduled",
        connections: true,
        linkedinPost,
      };
    }, accountType);
    await page.goto("/post/post_fixture0001");
    await expect(
      page.getByRole("textbox", { name: "Post content" })
    ).toHaveValue("New draft caption");
    const title = page.getByRole("textbox", { name: "Document title" });
    await expect(title).toHaveValue("Quarterly results");
    await title.fill("Annual results");
    await openOptions(page);
    const audience = page.getByRole("combobox", { name: "LinkedIn audience" });
    await expect(audience).toHaveValue("CONNECTIONS");
    if (accountType === "organization") {
      await expect(page.getByRole("alert")).toContainText("LinkedIn Pages");
    }
    const reshare = page.getByRole("switch", { name: "Disable resharing" });
    await expect(reshare).toBeChecked({ checked: accountType === "member" });
    await reshare.focus();
    await page.keyboard.press("Space");
    await expect(reshare).toBeChecked({
      checked: accountType === "organization",
    });
    if (accountType === "organization") {
      await expect(
        audience.locator('option[value="LOGGED_IN"]')
      ).toBeDisabled();
    }
    await audience.selectOption("PUBLIC");
    await expect(audience).toHaveValue("PUBLIC");
    if (accountType === "organization") {
      await expect(audience).toBeDisabled();
    } else {
      await audience.selectOption("LOGGED_IN");
      await expect(
        page.getByText("Anyone signed in to LinkedIn", { exact: false })
      ).toBeVisible();
      await audience.selectOption("CONNECTIONS");
      await expect(audience).toHaveValue("CONNECTIONS");
    }
    await saveDraft(page);
    await expect
      .poll(() =>
        page.evaluate(() => window.fixtureConfig?.revisionWrites?.[0])
      )
      .toMatchObject({
        intent: "draft",
        replaceSelectedRevision: false,
        groups: [
          {
            segments: [
              {
                text: "New draft caption",
                title: "Annual results",
                media: [{ id: "media_deck12345678", altText: "Report cover" }],
              },
            ],
          },
        ],
        targets: [
          {
            connectionId: "connection_linkedin",
            settings: {
              platform: "LINKEDIN",
              values: {
                disableResharing: accountType === "organization",
                visibility:
                  accountType === "organization" ? "PUBLIC" : "CONNECTIONS",
              },
            },
          },
        ],
      });
  });
}

async function openOptions(page: Page) {
  const options = page.getByRole("button", {
    name: "Swaraj Bachu options",
    exact: true,
  });
  if (!(await options.isVisible())) {
    const open = page.getByRole("button", {
      name: "Open post settings",
      exact: true,
    });
    if (await open.isVisible()) {
      await open.click();
    }
  }
  await expect(options).toBeVisible();
  await options.click();
}

test("LinkedIn flags a mixed document and video until the video is removed", async ({
  page,
}, info) => {
  await page.addInitScript(() => {
    window.fixtureConfig = {
      revisionPost: "scheduled",
      connections: true,
      linkedinPost: "member",
      linkedinMixedMedia: true,
    };
  });
  await page.goto("/post/post_fixture0001");
  const remove = page.getByRole("button", {
    name: "Remove media",
    exact: true,
  });
  await expect(remove).toHaveCount(2);
  const open = page.getByRole("button", { name: "Open post settings" });
  const mobile = await open.isVisible();
  if (mobile) {
    await open.click();
  }
  const settings = mobile
    ? page.getByRole("dialog", { name: "Post settings", exact: true })
    : page.getByRole("complementary", { name: "Post settings" });
  await expect(
    settings.getByText(
      "Swaraj Bachu: LinkedIn does not support mixing images, videos, and documents",
      { exact: true }
    )
  ).toBeVisible();
  await page.screenshot({ path: info.outputPath("mixed-linkedin.png") });
  if (mobile) {
    await page.keyboard.press("Escape");
  }
  await remove.last().click();
  await expect(remove).toHaveCount(1);
  if (mobile) {
    await open.click();
  }
  await expect(
    settings.getByText("Ready to publish", { exact: true })
  ).toBeVisible();
  if (mobile) {
    await page.keyboard.press("Escape");
  }
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => window.fixtureConfig?.revisionWrites?.[0]))
    .toMatchObject({
      intent: "draft",
      replaceSelectedRevision: false,
      groups: [
        {
          segments: [
            {
              title: "Quarterly results",
              media: [{ id: "media_deck12345678", altText: "Report cover" }],
            },
          ],
        },
      ],
    });
});

test("LinkedIn article card reloads, validates, clears and saves with a restricted audience", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.fixtureConfig = {
      revisionPost: "scheduled",
      connections: true,
      linkedinPost: "member",
      linkedinCard: true,
    };
  });
  await page.goto("/post/post_fixture0001");
  await expect(page.getByRole("textbox", { name: "Post content" })).toHaveValue(
    "New draft caption"
  );
  await openOptions(page);
  const title = page.getByLabel("Card title");
  await expect(title).toHaveValue("Selected article");
  await page.getByRole("button", { name: "Remove link card" }).click();
  await expect(title).toHaveCount(0);
  await page.getByRole("button", { name: "Add link card" }).click();
  const field = page.getByLabel("Card URL", { exact: true });
  await field.fill("https://user:secret@example.test/");
  await expect(
    page
      .getByRole("alert")
      .filter({ hasText: "Enter a LinkedIn card URL" })
      .first()
  ).toBeVisible();
  const uri = "https://example.test/next";
  await field.fill(uri);
  await title.fill("Next article");
  await page.getByLabel("Card description (optional)").fill("New issue");
  await expect(page.getByRole("link", { name: uri })).toHaveAttribute(
    "href",
    uri
  );
  await saveDraft(page);
  await expect
    .poll(() => page.evaluate(() => window.fixtureConfig?.revisionWrites?.[0]))
    .toMatchObject({
      targets: [
        {
          settings: {
            platform: "LINKEDIN",
            values: {
              visibility: "CONNECTIONS",
              disableResharing: true,
              card: { uri, title: "Next article", description: "New issue" },
            },
          },
        },
      ],
    });
});

test("LinkedIn review shows the approved article destination", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.fixtureConfig = {
      team: { role: "approver", publicShareLinks: false },
      revisionPost: "scheduled",
      linkedinPost: "member",
      linkedinCard: true,
      pendingReview: true,
    };
  });
  await page.goto("/posts");
  await page.getByRole("combobox").filter({ hasText: "Draft" }).click();
  await page.getByRole("option", { name: "Review queue" }).click();
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Approve post" });
  await expect(dialog.getByText("Selected article")).toBeVisible();
  await expect(
    dialog.getByRole("link", { name: "https://example.test/story" })
  ).toHaveAttribute("href", "https://example.test/story");
});

async function saveDraft(page: Page) {
  const settings = page.getByRole("dialog", { name: "Swaraj Bachu Settings" });
  await settings.getByRole("button", { name: "Close", exact: true }).click();
  await expect(settings).toHaveCount(0);
  const sheet = page.getByRole("dialog", {
    name: "Post settings",
    exact: true,
  });
  if (await sheet.isVisible()) {
    await sheet.getByRole("button", { name: "Close", exact: true }).click();
  }
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
}

test("LinkedIn poll reloads, clears and saves ordered choices without changing the audience", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.fixtureConfig = {
      revisionPost: "scheduled",
      connections: true,
      linkedinPost: "member",
      linkedinPoll: true,
    };
  });
  await page.goto("/post/post_fixture0001");
  await expect(page.getByRole("textbox", { name: "Post content" })).toHaveValue(
    "New draft caption"
  );
  await openOptions(page);
  await expect(page.getByRole("button", { name: "Add link card" })).toHaveCount(
    0
  );
  await page.getByRole("button", { name: "Edit poll (2)" }).click();
  const dialog = page.getByRole("dialog", { name: "LinkedIn poll" });
  await expect(dialog.getByLabel("Poll question")).toHaveValue("Which day?");
  await expect(dialog.getByLabel("Poll duration")).toHaveValue("THREE_DAYS");
  await dialog.getByRole("button", { name: "Remove poll" }).click();
  await expect(
    page.getByRole("button", { name: "Add link card" })
  ).toBeVisible();
  await page.getByRole("button", { name: "Add poll", exact: true }).click();
  await dialog.getByLabel("Poll question").fill("When?");
  await dialog.getByLabel("Choice 1").fill("Tuesday");
  await dialog.getByLabel("Choice 2").fill("x".repeat(31));
  const save = dialog.getByRole("button", { name: "Save poll" });
  await expect(save).toBeDisabled();
  await dialog.getByLabel("Choice 2").fill("Monday");
  await dialog.getByLabel("Poll duration").selectOption("ONE_DAY");
  await save.click();
  await saveDraft(page);
  await expect
    .poll(() => page.evaluate(() => window.fixtureConfig?.revisionWrites?.[0]))
    .toMatchObject({
      targets: [
        {
          settings: {
            platform: "LINKEDIN",
            values: {
              visibility: "CONNECTIONS",
              disableResharing: true,
              poll: {
                question: "When?",
                options: ["Tuesday", "Monday"],
                duration: "ONE_DAY",
              },
            },
          },
        },
      ],
    });
});
test("LinkedIn review shows the poll choices in order and voting period", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.fixtureConfig = {
      team: { role: "approver", publicShareLinks: false },
      revisionPost: "scheduled",
      linkedinPost: "member",
      linkedinPoll: true,
      pendingReview: true,
    };
  });
  await page.goto("/posts");
  await page.getByRole("combobox").filter({ hasText: "Draft" }).click();
  await page.getByRole("option", { name: "Review queue" }).click();
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Approve post" });
  await expect(dialog.getByText("Which day?")).toBeVisible();
  await expect(dialog.locator("ol li")).toHaveText(["Monday", "Tuesday"]);
  await expect(dialog.getByText("Poll duration · 3 days")).toBeVisible();
});

test("a LinkedIn member replaces a reshare without widening the audience", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.fixtureConfig = {
      revisionPost: "scheduled",
      connections: true,
      linkedinPost: "member",
      linkedinReshare: "urn:li:share:42",
    };
  });
  await page.goto("/post/post_fixture0001");
  await expect(page.getByRole("textbox", { name: "Post content" })).toHaveValue(
    "New draft caption"
  );
  await openOptions(page);
  const source = page.getByLabel("Original LinkedIn post URN");
  await expect(source).toHaveValue("urn:li:share:42");
  await page.getByRole("button", { name: "Remove reshare" }).click();
  await expect(
    page.getByRole("button", { name: "Add link card" })
  ).toBeVisible();
  await page.getByRole("button", { name: "Reshare a post" }).click();
  await expect(page.getByRole("button", { name: "Add poll" })).toHaveCount(0);
  await source.fill("https://other.test/feed/update/urn:li:share:42");
  await expect(source).toHaveAttribute("aria-invalid", "true");
  const link = page.getByRole("link", { name: "Original LinkedIn post" });
  await expect(link).toHaveCount(0);
  const url = "https://www.linkedin.com/feed/update/urn:li:ugcPost:123";
  await source.fill(url + "/?tracking=abc");
  await expect(source).toHaveValue("urn:li:ugcPost:123");
  await expect(link).toHaveAttribute("href", url);
  await saveDraft(page);
  await expect
    .poll(() => page.evaluate(() => window.fixtureConfig?.revisionWrites?.[0]))
    .toMatchObject({
      targets: [
        {
          settings: {
            platform: "LINKEDIN",
            values: {
              visibility: "CONNECTIONS",
              disableResharing: true,
              reshareOf: "urn:li:ugcPost:123",
            },
          },
        },
      ],
    });
});
test("LinkedIn review shows the original post for a reshare", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.fixtureConfig = {
      team: { role: "approver", publicShareLinks: false },
      revisionPost: "scheduled",
      linkedinPost: "member",
      linkedinReshare: "urn:li:share:42",
      linkedinAudience: "LOGGED_IN",
      pendingReview: true,
    };
  });
  await page.goto("/posts");
  await page.getByRole("combobox").filter({ hasText: "Draft" }).click();
  await page.getByRole("option", { name: "Review queue" }).click();
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Approve post" });
  await expect(
    dialog.getByText(
      "LinkedIn audience · Signed-in LinkedIn members · Resharing disabled"
    )
  ).toBeVisible();
  await expect(
    dialog.getByRole("link", {
      name: "Original LinkedIn post · urn:li:share:42",
    })
  ).toHaveAttribute(
    "href",
    "https://www.linkedin.com/feed/update/urn:li:share:42"
  );
});

for (const accountType of ["member", "organization"] as const) {
  test(
    "Signed-in audience survives " +
      accountType +
      " draft reload and unrelated changes",
    async ({ page }) => {
      await page.addInitScript((linkedinPost) => {
        window.fixtureConfig = {
          revisionPost: "scheduled",
          connections: true,
          linkedinPost,
          linkedinAudience: "LOGGED_IN",
        };
      }, accountType);
      await page.goto("/post/post_fixture0001");
      await expect(
        page.getByRole("textbox", { name: "Post content" })
      ).toHaveValue("New draft caption");
      await openOptions(page);
      const audience = page.getByRole("combobox", {
        name: "LinkedIn audience",
      });
      await expect(audience).toHaveValue("LOGGED_IN");
      if (accountType === "organization") {
        await expect(page.getByRole("alert")).toContainText("LinkedIn Pages");
      }
      await page.getByRole("switch", { name: "Disable resharing" }).click();
      await expect(audience).toHaveValue("LOGGED_IN");
      await saveDraft(page);
      await expect
        .poll(() =>
          page.evaluate(() => window.fixtureConfig?.revisionWrites?.[0])
        )
        .toMatchObject({
          targets: [
            {
              settings: {
                platform: "LINKEDIN",
                values: {
                  visibility: "LOGGED_IN",
                  disableResharing: accountType === "organization",
                },
              },
            },
          ],
        });
    }
  );
}

test("LinkedIn mentions distinguish repeated names, reject malformed recipients and save in text order", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.fixtureConfig = {
      revisionPost: "scheduled",
      connections: true,
      linkedinPost: "member",
      linkedinMentions: true,
    };
  });
  await page.goto("/post/post_fixture0001");
  await expect(page.getByRole("textbox", { name: "Post content" })).toHaveValue(
    "Jane and Jane at Acme"
  );
  await openOptions(page);
  await page.getByRole("button", { name: "Remove mention Jane at 0" }).click();
  const add = page.getByRole("button", { name: "Add mention" });
  await add.click();
  const name = page.getByLabel("Name in caption");
  const urn = page.getByLabel("Member or Page URN");
  const save = page.getByRole("button", { name: "Save mention" });
  await name.fill("Acme");
  await urn.fill("urn:li:share:42");
  await expect(save).toBeDisabled();
  await urn.fill("urn:li:organization:42");
  await save.click();
  await add.click();
  await name.fill("Jane");
  await urn.fill("urn:li:person:DEF");
  await expect(save).toBeDisabled();
  await page.getByLabel("Name occurrence").selectOption("9");
  await save.click();
  await expect(
    page.getByRole("button", { name: "Remove mention Jane at 9" })
  ).toBeVisible();
  await saveDraft(page);
  await expect
    .poll(() => page.evaluate(() => window.fixtureConfig?.revisionWrites?.[0]))
    .toMatchObject({
      targets: [
        {
          settings: {
            platform: "LINKEDIN",
            values: {
              visibility: "CONNECTIONS",
              mentions: [
                { start: 9, name: "Jane", urn: "urn:li:person:DEF" },
                { start: 17, name: "Acme", urn: "urn:li:organization:42" },
              ],
            },
          },
        },
      ],
    });
});
test("LinkedIn review shows the mention and its selected caption", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.fixtureConfig = {
      team: { role: "approver", publicShareLinks: false },
      revisionPost: "scheduled",
      linkedinPost: "member",
      linkedinMentions: true,
      pendingReview: true,
    };
  });
  await page.goto("/posts");
  await page.getByRole("combobox").filter({ hasText: "Draft" }).click();
  await page.getByRole("option", { name: "Review queue" }).click();
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Approve post" });
  await expect(dialog.getByText("urn:li:person:ABC")).toBeVisible();
  await expect(dialog.locator("mark")).toHaveText("Jane");
  await expect(
    dialog.locator("p").filter({ has: page.locator("mark") })
  ).toHaveText("Jane at launch");
  await expect(dialog.getByText("Jane and Jane at Acme")).toHaveCount(0);
});
