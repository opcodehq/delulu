import { expect, test } from "@playwright/test";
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
