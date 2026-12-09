import { expect, test } from "@playwright/test";
import { guardFixtureRequests } from "./fixture-guards";

guardFixtureRequests();
const now = "2026-12-08T12:00:00.000Z";
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    window.fixtureConfig = {
      cmsConnections: [
        {
          id: "cms_north",
          workspaceId: "workspace_a",
          provider: "wordpress_self_hosted",
          name: "North editorial",
          siteUrl: "https://example.com",
          canPublish: true,
          connectedAt: "2026-12-08T12:00:00.000Z",
        },
      ],
    };
  });
});

test("authors structured blocks, saves and explicitly selects a saved revision", async ({
  page,
}) => {
  await page.goto("/articles");
  await expect(
    page.getByText("No articles yet.", { exact: true })
  ).toBeVisible();
  await page.getByRole("button", { name: "New article", exact: true }).click();
  await page
    .getByLabel("Article title", { exact: true })
    .fill("Launch notes for our customers");
  await page
    .getByLabel("Summary", { exact: true })
    .fill("What is changing this week");
  await page
    .getByLabel("Text 1", { exact: true })
    .fill("A long article with a clear introduction.");
  await page.getByLabel("bold", { exact: true }).check();
  await page
    .getByLabel("New block type", { exact: true })
    .selectOption("heading");
  await page.getByRole("button", { name: "Add block", exact: true }).click();
  await page.getByLabel("Text 1", { exact: true }).last().fill("Next steps");
  const save = page.getByRole("button", { name: "Save article", exact: true });
  expect((await save.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await save.click();
  await expect(
    page.getByText("Draft revision 1", { exact: true })
  ).toBeVisible();
  await expect(
    page.getByText("No publication selected.", { exact: false })
  ).toBeVisible();
  await page
    .getByLabel("Destination site", { exact: true })
    .selectOption("cms_north");
  await page
    .getByLabel("WordPress status", { exact: true })
    .selectOption("publish");
  await page
    .getByRole("button", { name: "Send selected revision", exact: true })
    .click();
  await expect(
    page.getByText("Revision 1 · create · queued", { exact: true })
  ).toBeVisible();
  const writes = await page.evaluate(() => window.fixtureConfig?.articleWrites);
  expect(writes).toHaveLength(2);
  expect(writes?.[0]).toMatchObject({
    workspaceId: "workspace_a",
    method: "POST",
    body: {
      content: {
        title: "Launch notes for our customers",
        summary: "What is changing this week",
        document: {
          version: 1,
          blocks: [
            {
              type: "paragraph",
              children: [
                {
                  type: "text",
                  text: "A long article with a clear introduction.",
                  marks: ["bold"],
                },
              ],
            },
            {
              type: "heading",
              level: 2,
              children: [{ type: "text", text: "Next steps" }],
            },
          ],
        },
      },
    },
  });
  expect(writes?.[1]).toMatchObject({
    body: {
      expectedVersion: 1,
      connectionId: "cms_north",
      operation: "create",
      options: { status: "publish" },
    },
  });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth
    )
  ).toBe(true);
  await page.screenshot({
    path: test.info().outputPath("articles.png"),
    fullPage: true,
  });
});

test("saving later draft changes keeps the selected publication unchanged", async ({
  page,
}) => {
  await page.addInitScript((timestamp) => {
    window.fixtureConfig ??= {};
    window.fixtureConfig.articles = [
      {
        id: "article_existing",
        workspaceId: "workspace_a",
        draftVersion: 1,
        draftRevisionId: "revision_1",
        content: {
          title: "Selected title",
          document: {
            version: 1,
            blocks: [
              {
                type: "paragraph",
                children: [{ type: "text", text: "Selected body" }],
              },
            ],
          },
        },
        publications: [
          {
            id: "publication_1",
            articleId: "article_existing",
            connectionId: "cms_north",
            revisionId: "revision_1",
            revisionNumber: 1,
            operation: "create",
            options: { status: "publish" },
            status: "queued",
            scheduledAt: timestamp,
            remoteId: null,
            remoteUrl: null,
            error: null,
          },
        ],
        createdAt: timestamp,
        updatedAt: timestamp,
      },
    ];
  }, now);
  await page.goto("/articles");
  await page
    .getByLabel("Article", { exact: true })
    .selectOption("article_existing");
  await page
    .getByLabel("Article title", { exact: true })
    .fill("Unselected revised title");
  await expect(
    page.getByRole("button", { name: "Send selected revision", exact: true })
  ).toBeDisabled();
  await page.getByRole("button", { name: "Save article", exact: true }).click();
  await expect(
    page.getByText("Draft revision 2", { exact: true })
  ).toBeVisible();
  await expect(
    page.getByText("Revision 1 · create · queued", { exact: true })
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Cancel publication", exact: true })
    .click();
  await expect(
    page.getByText("Revision 1 · create · cancelled", { exact: true })
  ).toBeVisible();
});

test("a stale save keeps the authored text and surfaces a conflict", async ({
  page,
}) => {
  await page.addInitScript((timestamp) => {
    window.fixtureConfig ??= {};
    window.fixtureConfig.articleConflict = true;
    window.fixtureConfig.articles = [
      {
        id: "article_existing",
        workspaceId: "workspace_a",
        draftVersion: 1,
        draftRevisionId: "revision_1",
        content: {
          title: "Existing title",
          document: { version: 1, blocks: [] },
        },
        publications: [],
        createdAt: timestamp,
        updatedAt: timestamp,
      },
    ];
  }, now);
  await page.goto("/articles");
  await page
    .getByLabel("Article", { exact: true })
    .selectOption("article_existing");
  await page.getByLabel("Article title", { exact: true }).fill("Unsaved title");
  await page.getByRole("button", { name: "Save article", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("This article changed");
  await expect(page.getByLabel("Article title", { exact: true })).toHaveValue(
    "Unsaved title"
  );
  await expect(
    page.getByText("Draft revision 1", { exact: true })
  ).toBeVisible();
});

test("the site connection form probes a self-hosted site and clears the password", async ({
  page,
}) => {
  await page.goto("/articles");
  await page.getByLabel("Site name", { exact: true }).fill("Customer journal");
  await page
    .getByLabel("Site URL", { exact: true })
    .fill("https://journal.example.com");
  await page
    .getByLabel("WordPress username", { exact: true })
    .fill("publisher");
  await page
    .getByLabel("Application password", { exact: true })
    .fill("test application password");
  await page
    .getByRole("button", { name: "Connect self-hosted site", exact: true })
    .click();
  await expect(
    page.getByText("Customer journal · https://journal.example.com", {
      exact: true,
    })
  ).toBeVisible();
  await expect(
    page.getByLabel("Application password", { exact: true })
  ).toHaveValue("");
});

test("article load errors offer an explicit retry", async ({ page }) => {
  await page.addInitScript(() => {
    window.fixtureConfig ??= {};
    window.fixtureConfig.failures = { "/articles": 1 };
  });
  await page.goto("/articles");
  await expect(
    page.getByText("Could not load articles.", { exact: true })
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Retry articles", exact: true })
    .click();
  await expect(
    page.getByText("No articles yet.", { exact: true })
  ).toBeVisible();
});
