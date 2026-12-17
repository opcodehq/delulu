import { expect, test } from "@playwright/test";
import { guardFixtureRequests, records } from "./fixture-guards";

guardFixtureRequests();

test("public welcome pages isolate two brands and unknown pages have no signed-in data reads", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const base = {
      logoUrl: null,
      darkLogoUrl: null,
      supportUrl: "https://support.example.com",
      privacyUrl: "https://legal.example.com/privacy",
      termsUrl: null,
      revision: 1,
    };
    window.fixtureConfig = {
      publicBrands: [
        {
          ...base,
          id: "brand_north",
          publicSlug: "brand-111111111111111111111111",
          displayName: "North Studio with a long customer-facing name",
          accentColor: "#ffffff",
        },
        {
          ...base,
          id: "brand_south",
          publicSlug: "brand-222222222222222222222222",
          displayName: "South Studio",
          accentColor: "#123456",
        },
      ],
    };
  });
  await page.goto("/b/brand-111111111111111111111111");
  await expect(
    page.getByRole("heading", {
      name: "Welcome to North Studio with a long customer-facing name",
    })
  ).toBeVisible();
  await expect(page).toHaveTitle(
    "North Studio with a long customer-facing name"
  );
  await expect(
    page.getByRole("link", { name: "Sign in", exact: true })
  ).toHaveCSS("color", "rgb(0, 0, 0)");
  expect(
    (
      await page
        .getByRole("link", { name: "Sign in", exact: true })
        .boundingBox()
    )?.height
  ).toBeGreaterThanOrEqual(44);
  await expect(
    page.getByRole("link", { name: "Support", exact: true })
  ).toHaveAttribute("href", "https://support.example.com");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth
    )
  ).toBe(true);
  expect(
    (await records(page)).every((item) => item.url.startsWith("/v1/brands/"))
  ).toBe(true);
  await page.screenshot({
    path: test.info().outputPath("branded-welcome.png"),
    fullPage: true,
  });
  const entry = "/b/brand-111111111111111111111111";
  const signIn = page.getByRole("link", { name: "Sign in", exact: true });
  await expect(signIn).toHaveAttribute("href", entry + "/sign-in");
  await signIn.focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("heading", {
      name: "Sign in to North Studio with a long customer-facing name",
    })
  ).toBeVisible();
  const create = page.getByRole("link", { name: "Create account" });
  await expect(create).toHaveAttribute("href", entry + "/sign-up");
  await expect(page.getByRole("link", { name: "Privacy" })).toHaveAttribute(
    "href",
    "https://legal.example.com/privacy"
  );
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth
    )
  ).toBe(true);
  await page.screenshot({
    path: test.info().outputPath("branded-sign-in.png"),
    fullPage: true,
  });
  await create.click();
  await expect(
    page.getByRole("heading", {
      name: "Create an account with North Studio with a long customer-facing name",
    })
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Sign in", exact: true })
  ).toHaveAttribute("href", entry + "/sign-in");
  await page.goto("/b/brand-222222222222222222222222/sign-in/factor-one");
  await expect(
    page.getByRole("heading", { name: "Sign in to South Studio" })
  ).toBeVisible();
  await expect(page.getByText("North Studio", { exact: false })).toHaveCount(0);
  await page.goto("/b/brand-333333333333333333333333/sign-in");
  await expect(
    page.getByRole("heading", { name: "Brand page not found" })
  ).toBeVisible();
  await page.goto("/b/brand-222222222222222222222222");
  await expect(
    page.getByRole("heading", { name: "Welcome to South Studio" })
  ).toBeVisible();
  await expect(page.getByText("North Studio", { exact: false })).toHaveCount(0);
  await page.goto("/b/brand-333333333333333333333333");
  await expect(
    page.getByRole("heading", { name: "Brand page not found" })
  ).toBeVisible();
  expect(
    (await records(page)).every((item) => item.url.startsWith("/v1/brands/"))
  ).toBe(true);
});

test("personal workspaces preserve the default shell without brand requests", async ({
  page,
}) => {
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Overview", exact: true })
  ).toBeVisible();
  expect(
    (await records(page)).filter((item) => item.url.endsWith("/brand"))
  ).toEqual([]);
  await expect(page.locator('[data-brand-id="default"]')).toHaveCount(1);
});

test("workspace appearance retries and a broken logo falls back accessibly", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.fixtureConfig = {
      failures: { "/workspace_a/brand": 1 },
      workspaceBrands: {
        workspace_a: {
          id: "brand_north",
          publicSlug: "brand-111111111111111111111111",
          displayName: "North Studio",
          accentColor: "#123456",
          logoUrl: "https://assets.example.com/broken.png",
          darkLogoUrl: null,
          supportUrl: null,
          privacyUrl: null,
          termsUrl: null,
          revision: 1,
        },
      },
    };
  });
  await page.goto("/");
  await expect(page.getByRole("alert")).toContainText(
    "Could not load workspace appearance."
  );
  await page.getByRole("button", { name: "Retry appearance" }).click();
  await expect(
    page.getByRole("heading", { name: "Overview", exact: true })
  ).toBeVisible();
  await expect(page.locator('[data-brand-id="brand_north"]')).toHaveCount(1);
  await expect(page.locator('[aria-label="North Studio"] img')).toHaveCount(0);
  await expect(page).toHaveTitle("North Studio");
});

test("switching customers clears old branding while a slow new brand loads", async ({
  page,
}, info) => {
  test.skip(
    info.project.name !== "desktop",
    "Uses the desktop workspace switcher"
  );
  await page.addInitScript(() => {
    const base = {
      publicSlug: "brand-111111111111111111111111",
      accentColor: "#123456",
      logoUrl: null,
      darkLogoUrl: null,
      supportUrl: null,
      privacyUrl: null,
      termsUrl: null,
      revision: 1,
    };
    window.fixtureConfig = {
      workspaceBrands: {
        workspace_a: {
          ...base,
          id: "brand_north",
          displayName: "North Studio",
        },
        workspace_b: {
          ...base,
          id: "brand_south",
          displayName: "South Studio",
        },
      },
    };
  });
  await page.goto("/");
  await expect(page.locator('[data-brand-id="brand_north"]')).toHaveCount(1);
  await page.getByRole("button", { name: "Toggle Sidebar" }).click();
  await page.evaluate(() => {
    window.fixtureConfig!.holdBrandWorkspaceId = "workspace_b";
  });
  await page.getByRole("combobox").filter({ hasText: "Workspace A" }).click();
  await page
    .getByRole("option", { name: "Workspace B (Personal)", exact: true })
    .click();
  await expect(page.getByText("Preparing workspace appearance…")).toBeVisible();
  await expect(page.locator('[data-brand-id="brand_north"]')).toHaveCount(0);
  await page.getByRole("combobox").filter({ hasText: "Workspace B" }).click();
  await page
    .getByRole("option", { name: "Workspace A (Personal)", exact: true })
    .click();
  await expect(page.locator('[data-brand-id="brand_north"]')).toHaveCount(1);
  await page.evaluate(() =>
    window.dispatchEvent(new Event("fixture:release-brand"))
  );
  await expect
    .poll(async () =>
      (await records(page)).every((item) => item.end !== undefined)
    )
    .toBe(true);
  await expect(page.locator('[data-brand-id="brand_south"]')).toHaveCount(0);
  await expect(page).toHaveTitle("North Studio");
});

test("branded dialog, select and popover portals inherit their own scope and preserve focus", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.fixtureConfig = {
      workspaceBrands: {
        workspace_a: {
          id: "brand_north",
          publicSlug: "brand-111111111111111111111111",
          displayName: "North Studio",
          accentColor: "#123456",
          logoUrl: null,
          darkLogoUrl: null,
          supportUrl: null,
          privacyUrl: null,
          termsUrl: null,
          revision: 1,
        },
      },
    };
  });
  await page.goto("/__controls");
  await expect(page.locator('[data-brand-id="brand_north"]')).toHaveCount(1);
  await expect(
    page.getByRole("heading", { name: "Control fixtures" })
  ).toBeVisible();
  const trigger = page.getByRole("button", {
    name: "Dialog trigger",
    exact: true,
  });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "Presentation dialog" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveCSS("--primary", "#123456");
  await expect(
    dialog.getByRole("button", { name: "Confirm action" })
  ).toHaveCSS("background-color", "rgb(18, 52, 86)");
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  const select = page.getByRole("combobox", { name: "Sample choice" });
  await select.click();
  await expect(page.getByRole("listbox")).toHaveCSS("--primary", "#123456");
  await page.keyboard.press("Escape");
  await expect(select).toBeFocused();
  await page.getByRole("button", { name: "Open popover" }).click();
  await expect(page.getByRole("button", { name: "Popover action" })).toHaveCSS(
    "background-color",
    "rgb(18, 52, 86)"
  );
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "Open popover" })
  ).toBeFocused();
});
