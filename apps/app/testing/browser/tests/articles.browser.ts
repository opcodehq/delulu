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
          destination: null,
          ready: true,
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
  await page.getByText("WordPress post details", { exact: true }).click();
  await page.getByLabel("Author ID", { exact: true }).fill("8");
  await page.getByLabel("Featured media ID", { exact: true }).fill("91");
  await page
    .getByLabel("Category IDs, separated by commas", { exact: true })
    .fill("4, 7");
  await page
    .getByLabel("Tag IDs, separated by commas", { exact: true })
    .fill("9");
  await page.getByLabel("Post slug", { exact: true }).fill("launch");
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
      options: {
        status: "publish",
        authorId: 8,
        featuredMediaId: 91,
        categories: [4, 7],
        tags: [9],
        slug: "launch",
      },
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
            remoteLiveId: null,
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
    page.getByText(
      "WordPress · Customer journal · https://journal.example.com",
      {
        exact: true,
      }
    )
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

test("sets up a Shopify destination and sends provider-specific options", async ({
  page,
}) => {
  await page.addInitScript((timestamp) => {
    window.fixtureConfig ??= {};
    window.fixtureConfig.cmsProviders = {
      shopify: true,
      wix: true,
      webflow: false,
    };
    window.fixtureConfig.cmsConnections?.push({
      id: "cms_shop",
      workspaceId: "workspace_a",
      provider: "shopify",
      name: "Example Store",
      siteUrl: "https://shop.example.com",
      canPublish: true,
      destination: null,
      ready: false,
      connectedAt: timestamp,
    });
    window.fixtureConfig.cmsChoices = {
      cms_shop: {
        provider: "shopify",
        blogs: [{ id: "gid://shopify/Blog/7", name: "News" }],
      },
    };
    window.fixtureConfig.articles = [
      {
        id: "article_existing",
        workspaceId: "workspace_a",
        draftVersion: 1,
        draftRevisionId: "revision_1",
        content: {
          title: "Store launch",
          document: {
            version: 1,
            blocks: [
              {
                type: "paragraph",
                children: [{ type: "text", text: "Body" }],
              },
            ],
          },
        },
        publications: [],
        createdAt: timestamp,
        updatedAt: timestamp,
      },
    ];
  }, now);
  await page.goto("/articles");
  await expect(
    page.getByText("Needs setup before articles can be sent.", { exact: true })
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Connect Webflow", exact: true })
  ).toBeDisabled();
  const connectWix = page.getByRole("button", {
    name: "Connect Wix",
    exact: true,
  });
  expect((await connectWix.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await page
    .getByLabel("Article", { exact: true })
    .selectOption("article_existing");
  await expect(
    page.locator('option[value="cms_shop"]').first()
  ).toHaveAttribute("disabled", "");
  const setup = page.getByRole("button", {
    name: "Set up Example Store",
    exact: true,
  });
  expect((await setup.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await setup.click();
  await page
    .getByLabel("Blog", { exact: true })
    .selectOption("gid://shopify/Blog/7");
  await page
    .getByLabel("Default author name", { exact: true })
    .fill("Editorial");
  await page
    .getByRole("button", { name: "Save destination", exact: true })
    .click();
  await expect(
    page.getByText("News · Editorial", { exact: true })
  ).toBeVisible();
  expect(
    await page.evaluate(() => window.fixtureConfig?.cmsWrites?.[0]?.body)
  ).toEqual({
    provider: "shopify",
    blogId: "gid://shopify/Blog/7",
    authorName: "Editorial",
  });
  await page
    .getByLabel("Destination site", { exact: true })
    .selectOption("cms_shop");
  await page
    .getByLabel("Shopify status", { exact: true })
    .selectOption("published");
  await page
    .getByLabel("Handle (optional)", { exact: true })
    .fill("store-launch");
  await page
    .getByLabel("Tags, separated by commas", { exact: true })
    .fill("news, launch");
  await page
    .getByRole("button", { name: "Send selected revision", exact: true })
    .click();
  await expect(
    page.getByText("Revision 1 · create · queued", { exact: true })
  ).toBeVisible();
  const writes = await page.evaluate(() => window.fixtureConfig?.articleWrites);
  expect(writes?.at(-1)).toMatchObject({
    body: {
      connectionId: "cms_shop",
      operation: "create",
      options: {
        provider: "shopify",
        status: "published",
        handle: "store-launch",
        tags: ["news", "launch"],
      },
    },
  });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth
    )
  ).toBe(true);
});

test("completes a Webflow callback by choosing one of several authorized sites", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.fixtureConfig ??= {};
    window.fixtureConfig.webflowSites = [
      { id: "site-a", name: "Marketing" },
      { id: "site-b", name: "Docs" },
    ];
    sessionStorage.setItem(
      "cms.oauth.webflow",
      JSON.stringify({ workspaceId: "workspace_a", state: "s1" })
    );
  });
  await page.goto("/articles/webflow-callback?code=webflow-code&state=s1");
  await expect(
    page.getByText("Choose the Webflow site to connect", { exact: true })
  ).toBeVisible();
  await page.getByRole("button", { name: "Connect Docs", exact: true }).click();
  await expect(
    page.getByText("Webflow · Docs · https://site-b.webflow.io", {
      exact: true,
    })
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Set up Docs", exact: true })
  ).toBeVisible();
  expect(new URL(page.url()).search).toBe("");
  const writes = await page.evaluate(() => window.fixtureConfig?.cmsWrites);
  expect(writes?.map((write) => write.body)).toEqual([
    { query: "code=webflow-code&state=s1" },
    { query: "state=s1", siteId: "site-b" },
  ]);
});

test("binds callbacks to the original provider, workspace and state", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.fixtureConfig ??= {};
    window.fixtureConfig.wordpressComAvailable = true;
    sessionStorage.setItem(
      "cms.oauth.webflow",
      JSON.stringify({ workspaceId: "workspace_a", state: "webflow-pending" })
    );
  });
  await page.goto("/articles");
  await page
    .getByRole("button", { name: "Connect WordPress.com", exact: true })
    .click();
  await expect(
    page.getByText(
      "WordPress.com · Editorial · https://editorial.example.com",
      { exact: true }
    )
  ).toBeVisible();
  expect(new URL(page.url()).search).toBe("");
  expect(
    await page.evaluate(() =>
      window.fixtureConfig?.cmsWrites?.map((write) => write.body)
    )
  ).toEqual([{ state: "wordpress-pending", code: "wp-code" }]);
  expect(
    await page.evaluate(() => sessionStorage.getItem("cms.oauth.wordpress"))
  ).toBeNull();
  expect(
    await page.evaluate(() => sessionStorage.getItem("cms.oauth.webflow"))
  ).toBeTruthy();
  await page.goto(
    "/articles/webflow-callback?state=wordpress-pending&code=wrong"
  );
  await expect(
    page.getByText("does not match a pending connection")
  ).toBeVisible();
  expect(new URL(page.url()).search).toBe("");
  expect(
    await page.evaluate(() => window.fixtureConfig?.cmsWrites ?? [])
  ).toEqual([]);
  expect(
    await page.evaluate(() => sessionStorage.getItem("cms.oauth.webflow"))
  ).toBeTruthy();
});

test("does not spend another workspace's Wix state or a matching state on unrelated pages", async ({
  page,
}) => {
  await page.addInitScript(() => {
    sessionStorage.setItem(
      "cms.oauth.wix",
      JSON.stringify({ workspaceId: "workspace_b", state: "wix-pending" })
    );
    sessionStorage.setItem(
      "cms.oauth.shopify",
      JSON.stringify({ workspaceId: "workspace_a", state: "shopify-pending" })
    );
  });
  await page.goto(
    "/articles/wix-callback?state=wix-pending&signedInstance=fixture"
  );
  await expect(
    page.getByText("does not match a pending connection")
  ).toBeVisible();
  expect(new URL(page.url()).search).toBe("");
  expect(
    await page.evaluate(() => sessionStorage.getItem("cms.oauth.wix"))
  ).toBeTruthy();
  await page.goto("/articles?state=shopify-pending&code=wrong-page");
  await expect(
    page.getByRole("button", { name: "Connect Shopify" })
  ).toBeVisible();
  expect(
    await page.evaluate(() => sessionStorage.getItem("cms.oauth.shopify"))
  ).toBeTruthy();
  await page.goto(
    "/articles/shopify-callback?state=shopify-pending&error=access_denied"
  );
  await expect(
    page.getByText("Authorization was not completed. Reconnect to continue.")
  ).toBeVisible();
  expect(
    await page.evaluate(() => sessionStorage.getItem("cms.oauth.shopify"))
  ).toBeNull();
  expect(new URL(page.url()).search).toBe("");
});

test("saves article 101, keeps typing through refresh and returns to the newest page", async ({
  page,
}) => {
  await page.addInitScript((timestamp) => {
    window.fixtureConfig ??= {};
    window.fixtureConfig.articles = Array.from({ length: 101 }, (_, index) => ({
      id: "article_" + index,
      workspaceId: "workspace_a",
      draftVersion: 1,
      draftRevisionId: "revision_" + index,
      content: {
        title: "Article " + index,
        document: {
          version: 1 as const,
          blocks: [
            {
              type: "paragraph" as const,
              children: [{ type: "text" as const, text: "Body" }],
            },
          ],
        },
      },
      publications: [],
      createdAt: timestamp,
      updatedAt: timestamp,
    }));
  }, now);
  await page.goto("/articles");
  const select = page.getByLabel("Article", { exact: true });
  const older = page.getByRole("button", { name: "Older articles" });
  await expect(older).toBeVisible();
  await older.click();
  await select.selectOption("article_100");
  const title = page.getByRole("textbox", {
    name: "Article title",
    exact: true,
  });
  await expect(title).toHaveValue("Article 100");
  await expect(
    page.getByRole("button", { name: "Newer articles" })
  ).toBeVisible();
  await title.fill("New title");
  await page.evaluate(() => {
    window.fixtureConfig!.holdArticleList = true;
  });
  const save = page.getByRole("button", { name: "Save article", exact: true });
  await save.click();
  await expect(
    page.getByText("Draft revision 2", { exact: true })
  ).toBeVisible();
  await title.fill("Still writing");
  await page.evaluate(() => {
    window.fixtureConfig!.holdArticleList = false;
    window.dispatchEvent(new Event("fixture:release-article-list"));
  });
  await expect(select.locator("option")).toHaveCount(101);
  await expect(select).toHaveValue("article_100");
  await expect(title).toHaveValue("Still writing");
  await save.click();
  await expect(
    page.getByText("Draft revision 3", { exact: true })
  ).toBeVisible();
  await older.click();
  await expect(select.locator("option")).toHaveCount(3);
  await page
    .getByRole("button", { name: "Send selected revision", exact: true })
    .click();
  await expect(
    page.getByText("Revision 3 · create · queued", { exact: true })
  ).toBeVisible();
  await page.getByRole("button", { name: "Newer articles" }).click();
  await expect(select.locator("option").nth(1)).toHaveText("Still writing");
});

test("keeps reconciliation input local to each uncertain article publication", async ({
  page,
}) => {
  await page.addInitScript((timestamp) => {
    window.fixtureConfig ??= {};
    window.fixtureConfig.articles = [
      {
        id: "article_recovery",
        workspaceId: "workspace_a",
        draftVersion: 1,
        draftRevisionId: "revision_1",
        content: { title: "Recovery", document: { version: 1, blocks: [] } },
        createdAt: timestamp,
        updatedAt: timestamp,
        publications: ["first", "second"].map((id) => ({
          id,
          articleId: "article_recovery",
          connectionId: "cms_" + id,
          revisionId: "revision_1",
          revisionNumber: 1,
          operation: "create" as const,
          options: { status: "publish" as const },
          status: "unknown" as const,
          scheduledAt: timestamp,
          remoteId: null,
          remoteUrl: null,
          remoteLiveId: null,
          error: null,
        })),
      },
    ];
  }, now);
  await page.goto("/articles");
  await page
    .getByLabel("Article", { exact: true })
    .selectOption("article_recovery");
  await page.locator("#first-remote").fill("101");
  await expect(page.locator("#second-remote")).toHaveValue("");
  await expect(
    page.getByRole("button", { name: "Verify existing post" }).last()
  ).toBeDisabled();
});

test("checks Wix category and tag IDs before sending the selected revision", async ({
  page,
}) => {
  await page.addInitScript((timestamp) => {
    window.fixtureConfig ??= {};
    window.fixtureConfig.cmsChoices = {
      "cms_wix?wixTerms=categories&offset=0": {
        provider: "wix",
        members: [],
        terms: {
          kind: "categories",
          offset: 0,
          nextOffset: 1,
          items: [
            {
              id: "cf8df942-bebe-49aa-b106-a41b9d5a2ec7",
              name: "Architecture",
            },
          ],
        },
      },
      "cms_wix?wixTerms=categories&offset=1": {
        provider: "wix",
        members: [],
        terms: {
          kind: "categories",
          offset: 1,
          nextOffset: null,
          items: [
            { id: "713b0221-bbd2-4b1d-b881-8ef70d2afed0", name: "Exhibitions" },
          ],
        },
      },
      "cms_wix?wixTerms=tags&offset=0": {
        provider: "wix",
        members: [],
        terms: { kind: "tags", offset: 0, nextOffset: null, items: [] },
      },
    };
    window.fixtureConfig?.cmsConnections?.push({
      id: "cms_wix",
      workspaceId: "workspace_a",
      provider: "wix",
      name: "Wix Journal",
      siteUrl: "https://journal.example.com",
      canPublish: true,
      destination: "Ada",
      ready: true,
      connectedAt: timestamp,
    });
  }, now);
  await page.goto("/articles");
  await page.getByRole("button", { name: "New article", exact: true }).click();
  await page.getByLabel("Article title", { exact: true }).fill("Studio notes");
  await page
    .getByLabel("Text 1", { exact: true })
    .fill("This month's exhibition");
  await page.getByRole("button", { name: "Save article", exact: true }).click();
  await expect(
    page.getByText("Draft revision 1", { exact: true })
  ).toBeVisible();
  const destination = page.getByLabel("Destination site", { exact: true });
  await destination.selectOption("cms_wix");
  const categories = page.getByLabel("Wix category IDs", { exact: true });
  const tags = page.getByLabel("Wix tag IDs", { exact: true });
  const send = page.getByRole("button", {
    name: "Send selected revision",
    exact: true,
  });
  const category = "713b0221-bbd2-4b1d-b881-8ef70d2afed0";
  const tag = "ee1b1df3-14e3-4ae1-9e55-3f7cb93b5f1b";
  await expect(categories).toBeVisible();
  await categories.fill(category);
  await destination.selectOption("cms_north");
  await expect(categories).toHaveCount(0);
  await destination.selectOption("cms_wix");
  await expect(categories).toHaveValue("");
  await categories.fill(category + ", " + category.toUpperCase());
  await send.click();
  await expect(categories).toBeFocused();
  await categories.fill("");
  await categories.press("Tab");
  const browse = page.getByRole("button", {
    name: "Browse categories",
    exact: true,
  });
  await expect(browse).toBeFocused();
  await browse.press("Enter");
  await expect(page.getByLabel("Architecture", { exact: true })).toBeVisible();
  await page
    .getByRole("button", { name: "More categories", exact: true })
    .click();
  const choice = page.getByLabel("Exhibitions", { exact: true });
  await choice.check();
  await expect(categories).toHaveValue(category);
  await choice.uncheck();
  await expect(categories).toHaveValue("");
  await choice.check();
  await page.getByRole("button", { name: "Browse tags", exact: true }).click();
  await expect(
    page.getByText("No tags on this site.", { exact: true })
  ).toBeVisible();
  await tags.fill("not-a-guid");
  await send.click();
  await expect(tags).toBeFocused();
  await tags.fill(tag.toUpperCase());
  expect(await tags.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true
  );
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth
    )
  ).toBe(true);
  await page.screenshot({ path: test.info().outputPath("wix-terms.png") });
  await send.click();
  await expect(
    page.getByText("Revision 1 · create · queued", { exact: true })
  ).toBeVisible();
  await expect(
    page.getByText("Wix category IDs · " + category, { exact: true })
  ).toBeVisible();
  await expect(
    page.getByText("Wix tag IDs · " + tag, { exact: true })
  ).toBeVisible();
  const writes = await page.evaluate(() => window.fixtureConfig?.articleWrites);
  expect(writes).toHaveLength(2);
  expect(writes?.at(-1)?.body).toMatchObject({
    connectionId: "cms_wix",
    options: {
      provider: "wix",
      status: "draft",
      categoryIds: [category],
      tagIds: [tag],
    },
  });
});
