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
    const toggle = page.getByRole("switch", { name: "Connections only" });
    await expect(toggle).toBeChecked();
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
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    if (accountType === "organization") {
      await expect(toggle).toBeDisabled();
    } else {
      await toggle.click();
      await expect(toggle).toBeChecked();
    }
    await page
      .getByRole("dialog", { name: "Swaraj Bachu Settings" })
      .getByRole("button", { name: "Close", exact: true })
      .click();
    const sheet = page.getByRole("dialog", {
      name: "Post settings",
      exact: true,
    });
    if (await sheet.isVisible()) {
      await sheet.getByRole("button", { name: "Close", exact: true }).click();
    }
    await page.getByRole("button", { name: "Save draft", exact: true }).click();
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
  await page
    .getByRole("dialog", { name: "Swaraj Bachu Settings" })
    .getByRole("button", { name: "Close", exact: true })
    .click();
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
