import { expect, test } from "@playwright/test";
import { guardFixtureRequests } from "./fixture-guards";

guardFixtureRequests();

test("an empty agency list supports creation and a saved brand preview", async ({
  page,
}) => {
  await page.goto("/agency");
  await expect(
    page.getByText("No agencies yet.", { exact: false })
  ).toBeVisible();
  await page
    .getByLabel("Agency name", { exact: true })
    .fill("North Studio with a long customer-facing display name");
  const create = page.getByRole("button", {
    name: "Create agency",
    exact: true,
  });
  await page.keyboard.press("Tab");
  await expect(create).toBeFocused();
  expect((await create.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await create.click();
  await expect(page.getByLabel("Brand name", { exact: true })).toHaveValue(
    "North Studio with a long customer-facing display name"
  );
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth
    )
  ).toBe(true);
  await page.getByLabel("Brand name", { exact: true }).fill("North Brand");
  await page.getByLabel("Accent color", { exact: true }).fill("#123456");
  await expect(page.getByLabel("Brand preview", { exact: true })).toContainText(
    "North Brand"
  );
  await page.getByRole("button", { name: "Save brand", exact: true }).click();
  await expect(
    page.getByText("Saved revision 2", { exact: true })
  ).toBeVisible();
  const writes = await page.evaluate(() => window.fixtureConfig?.agencyWrites);
  expect(writes).toEqual([
    {
      method: "POST",
      body: {
        name: "North Studio with a long customer-facing display name",
        idempotencyKey: expect.any(String),
      },
    },
    {
      method: "PATCH",
      body: {
        expectedRevision: 1,
        displayName: "North Brand",
        accentColor: "#123456",
        published: false,
        logoUrl: null,
        darkLogoUrl: null,
        supportUrl: null,
        supportEmail: null,
        privacyUrl: null,
        termsUrl: null,
      },
    },
  ]);
  await page.screenshot({
    path: test.info().outputPath("agency.png"),
    fullPage: true,
  });
});

test("switching agencies isolates form state and a member cannot edit branding", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.fixtureConfig = {
      agencies: [
        {
          id: "agency_north",
          name: "North Studio",
          role: "owner",
          brand: {
            id: "brand_north",
            agencyId: "agency_north",
            displayName: "North Brand",
            accentColor: "#112233",
            revision: 1,
            updatedAt: "2026-10-05T12:00:00.000Z",
          },
        },
        {
          id: "agency_south",
          name: "South Studio",
          role: "member",
          brand: {
            id: "brand_south",
            agencyId: "agency_south",
            displayName: "South Brand",
            accentColor: "#445566",
            revision: 1,
            updatedAt: "2026-10-05T12:00:00.000Z",
          },
        },
      ],
    };
  });
  await page.goto("/agency");
  await expect(page.getByLabel("Brand name", { exact: true })).toHaveValue(
    "North Brand"
  );
  await page
    .getByLabel("Brand name", { exact: true })
    .fill("Unsaved north draft");
  await page.getByLabel("Agency", { exact: true }).selectOption("agency_south");
  await expect(page.getByLabel("Brand name", { exact: true })).toHaveValue(
    "South Brand"
  );
  await expect(page.getByLabel("Brand name", { exact: true })).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Save brand", exact: true })
  ).toHaveCount(0);
  await page.getByLabel("Agency", { exact: true }).selectOption("agency_north");
  await expect(page.getByLabel("Brand name", { exact: true })).toHaveValue(
    "North Brand"
  );
  await expect(page.getByLabel("Brand name", { exact: true })).toBeEnabled();
});

test("agency reads recover after a failed request", async ({ page }) => {
  await page.addInitScript(() => {
    window.fixtureConfig = { failures: { "/agencies": 1 } };
  });
  await page.goto("/agency");
  await expect(page.getByText("Could not load your agencies.")).toBeVisible();
  await page.getByRole("button", { name: "Retry agencies" }).click();
  await expect(
    page.getByText("No agencies yet.", { exact: false })
  ).toBeVisible();
});

test("a conflicting brand save preserves edits until the latest settings are loaded", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.fixtureConfig = {
      agencyConflict: true,
      agencies: [
        {
          id: "agency_north",
          name: "North Studio",
          role: "owner",
          brand: {
            id: "brand_north",
            agencyId: "agency_north",
            displayName: "North Brand",
            accentColor: "#112233",
            revision: 1,
            updatedAt: "2026-10-05T12:00:00.000Z",
          },
        },
      ],
    };
  });
  await page.goto("/agency");
  await page.getByLabel("Brand name", { exact: true }).fill("My unsaved brand");
  await page.getByRole("button", { name: "Save brand", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Brand settings changed");
  await expect(page.getByLabel("Brand name", { exact: true })).toHaveValue(
    "My unsaved brand"
  );
  await page.getByRole("button", { name: "Reload latest settings" }).click();
  await expect(page.getByLabel("Brand name", { exact: true })).toHaveValue(
    "Another administrator's brand"
  );
  await expect(
    page.getByText("Saved revision 2", { exact: true })
  ).toBeVisible();
});

test("an administrator enables approved branding and unsafe URLs preserve unsaved edits", async ({
  page,
}) => {
  await page.goto("/agency");
  await page.getByLabel("Agency name", { exact: true }).fill("Enabled Studio");
  await page
    .getByRole("button", { name: "Create agency", exact: true })
    .click();
  await expect(page.getByLabel("Brand name", { exact: true })).toHaveValue(
    "Enabled Studio"
  );
  await page
    .getByLabel("Logo URL", { exact: true })
    .fill("https://user:password@assets.example.com/logo.png");
  await page.getByRole("button", { name: "Save brand", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Use public HTTPS URLs");
  await expect(page.getByLabel("Logo URL", { exact: true })).toHaveValue(
    "https://user:password@assets.example.com/logo.png"
  );
  await page
    .getByLabel("Logo URL", { exact: true })
    .fill("https://assets.example.com/logo.png");
  await page
    .getByLabel("Support URL", { exact: true })
    .fill("https://support.example.com");
  await page.getByLabel("Support email", { exact: true }).fill("help@example");
  await page
    .getByLabel("Enable branded appearance and public welcome page")
    .check();
  await page.getByRole("button", { name: "Save brand", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText(
    "Use a valid support email address"
  );
  await page
    .getByLabel("Support email", { exact: true })
    .fill(" help@support.example.com ");
  await page.getByRole("button", { name: "Save brand", exact: true }).click();
  await expect(
    page.getByText("Saved revision 2", { exact: true })
  ).toBeVisible();
  expect(
    await page.evaluate(() =>
      window.fixtureConfig?.agencyWrites
        ?.filter((write) => write.method === "PATCH")
        .map((write) => (write.body as { supportEmail?: unknown }).supportEmail)
    )
  ).toEqual(["help@support.example.com"]);
  await expect(page.getByLabel("Support email", { exact: true })).toHaveValue(
    "help@support.example.com"
  );
  await expect(
    page.getByRole("link", { name: "Open brand welcome page" })
  ).toHaveAttribute("href", "/b/brand-000000000000000000000001");
  await expect(
    page.getByLabel("Enable branded appearance and public welcome page")
  ).toBeChecked();

  const supportEmail = page.getByLabel("Support email", { exact: true });
  await supportEmail.clear();
  await page.getByRole("button", { name: "Save brand", exact: true }).click();
  await expect(
    page.getByText("Saved revision 3", { exact: true })
  ).toBeVisible();
  const lastWrite = await page.evaluate(() =>
    window.fixtureConfig?.agencyWrites?.at(-1)
  );
  expect(lastWrite).toMatchObject({
    method: "PATCH",
    body: { expectedRevision: 2, supportEmail: null },
  });
  await expect(supportEmail).toHaveValue("");
});

test("agency input survives workspace bootstrap without duplicate agency reads", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.fixtureConfig = { workspaceLatency: { workspaces: 1200 } };
  });
  await page.goto("/agency");
  await page
    .getByLabel("Agency name", { exact: true })
    .fill("A draft while workspaces load");
  await expect(
    page.getByText("No agencies yet.", { exact: false })
  ).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("delulu.workspaceId")))
    .toBe("workspace_a");
  await expect(page.getByLabel("Agency name", { exact: true })).toHaveValue(
    "A draft while workspaces load"
  );
});
