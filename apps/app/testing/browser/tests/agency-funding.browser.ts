import type { AgencyFundingView } from "@delulu/core/domain/agency-funding";
import { expect, type Page, test } from "@playwright/test";
import type { FixtureConfig } from "../fixtures";
import { guardFixtureRequests } from "./fixture-guards";

guardFixtureRequests();
const providerDestination = /\/__billing-confirmation\?agency=agency_north$/;
const snapshot = (
  overrides: Partial<AgencyFundingView> = {}
): AgencyFundingView => ({
  accountId: "billing_account_north",
  agencyId: "agency_north",
  status: "unfunded",
  plan: null,
  currentPeriodEnd: null,
  cancelAtPeriodEnd: false,
  usage: {
    socialAccounts: 0,
    monthlyPosts: 0,
    mediaStorageBytes: 0,
    apiRequestsPerMonth: 0,
    dmsSent: 0,
    dmsSkipped: 0,
    transcriptionsUsed: 0,
  },
  capacity: { customers: 3, members: 10, customersUsed: 0, membersUsed: 1 },
  checkoutPending: false,
  reconciliationPending: false,
  freshStartRequired: false,
  operationPending: false,
  purgeInProgress: false,
  ...overrides,
});
const configure = (page: Page, config: Partial<FixtureConfig> = {}) =>
  page.addInitScript(
    (fixture) => {
      window.fixtureConfig = fixture;
    },
    {
      financialAccounts: [
        {
          agencyId: "agency_north",
          accountId: "billing_account_north",
          name: "North studio with a long financial account name",
        },
      ],
      agencyFunding: { agency_north: snapshot() },
      ...config,
    }
  );

test("uses the supported team plan and explicit currency/interval for agency checkout", async ({
  page,
}) => {
  await configure(page);
  await page.goto("/agency/billing");
  await expect(
    page.getByRole("heading", { name: "Activate your agency plan" })
  ).toBeVisible();
  await page.getByLabel("Currency", { exact: true }).selectOption("INR");
  await page
    .getByLabel("Billing interval", { exact: true })
    .selectOption("YEARLY");
  await expect(
    page.getByText("Vibe · ₹8899 per year.", { exact: false })
  ).toBeVisible();
  const activate = page.getByRole("button", {
    name: "Activate agency plan",
    exact: true,
  });
  expect((await activate.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await activate.click();
  await expect(page).toHaveURL(providerDestination);
  const writes = await page.evaluate(() => window.fixtureConfig?.fundingWrites);
  expect(writes).toEqual([
    {
      path: "/v1/agency-billing/agency_north/checkout",
      body: {
        plan: "VIBE",
        interval: "YEARLY",
        currency: "INR",
        idempotencyKey: expect.any(String),
        purpose: "purchase",
      },
    },
  ]);
});

test("recovers a provider failure by resuming the existing checkout", async ({
  page,
}) => {
  await configure(page, { fundingCheckoutFailureCount: 1 });
  await page.goto("/agency/billing");
  await page
    .getByRole("button", { name: "Activate agency plan", exact: true })
    .click();
  await expect(page.getByRole("alert")).toContainText("Resume checkout");
  await page
    .getByRole("button", { name: "Resume agency checkout", exact: true })
    .click();
  await expect(page).toHaveURL(providerDestination);
  const writes = await page.evaluate(() => window.fixtureConfig?.fundingWrites);
  expect(writes?.map((write) => write.path)).toEqual([
    "/v1/agency-billing/agency_north/checkout",
    "/v1/agency-billing/agency_north/checkout/resume",
  ]);
});

test("requires explicit acknowledgement before buying a fresh empty setup", async ({
  page,
}) => {
  await configure(page, {
    agencyFunding: {
      agency_north: snapshot({
        status: "suspended",
        plan: "VIBE",
        freshStartRequired: true,
      }),
    },
  });
  await page.goto("/agency/billing");
  const start = page.getByRole("button", {
    name: "Start a new empty agency setup",
    exact: true,
  });
  await expect(start).toBeDisabled();
  const acknowledgement = page.getByRole("checkbox", {
    name: "I understand deleted content cannot be restored.",
    exact: false,
  });
  await acknowledgement.check();
  await expect(start).toBeEnabled();
  await start.click();
  await expect(page).toHaveURL(providerDestination);
  const writes = await page.evaluate(() => window.fixtureConfig?.fundingWrites);
  expect(writes?.[0]?.body).toMatchObject({
    purpose: "fresh_start",
    acknowledgeDataDeletion: true,
  });
});

test("keeps ambiguous billing operations and payments from starting another purchase", async ({
  page,
}) => {
  await configure(page, {
    agencyFunding: {
      agency_north: snapshot({
        operationPending: true,
        reconciliationPending: true,
      }),
    },
  });
  await page.goto("/agency/billing");
  await expect(
    page.getByRole("button", { name: "Activate agency plan", exact: true })
  ).toBeDisabled();
  await expect(
    page.getByText("Further billing changes are paused.", { exact: false })
  ).toBeVisible();
  expect(
    await page.evaluate(() => window.fixtureConfig?.fundingWrites ?? [])
  ).toEqual([]);
});

test("does not infer financial access from the selected personal workspace", async ({
  page,
}) => {
  await configure(page, { financialAccounts: [] });
  await page.goto("/agency/billing");
  await expect(
    page.getByText("You do not administer an agency billing account.", {
      exact: false,
    })
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Activate agency plan", exact: true })
  ).toHaveCount(0);
});

test("treats a checkout return as processing until the server confirms payment", async ({
  page,
}) => {
  await configure(page, {
    agencyFunding: { agency_north: snapshot({ checkoutPending: true }) },
  });
  await page.goto("/agency/billing?status=processing");
  await expect(
    page.getByText("Waiting for verified payment confirmation", {
      exact: false,
    })
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Agency plan active" })
  ).toHaveCount(0);
  await page.evaluate(() => {
    const view = window.fixtureConfig!.agencyFunding!.agency_north!;
    window.fixtureConfig!.agencyFunding!.agency_north = {
      ...view,
      status: "active",
      plan: "VIBE",
      checkoutPending: false,
    };
  });
  await page.getByRole("button", { name: "Refresh plan status" }).click();
  await expect(
    page.getByRole("heading", { name: "Agency plan active" })
  ).toBeVisible();
  await page.screenshot({
    path: test.info().outputPath("agency-funding-active.png"),
    fullPage: true,
  });
});

test("ignores a late checkout response after switching financial accounts", async ({
  page,
}) => {
  await configure(page, {
    financialAccounts: [
      {
        agencyId: "agency_north",
        accountId: "billing_account_north",
        name: "North studio",
      },
      {
        agencyId: "agency_south",
        accountId: "billing_account_south",
        name: "South studio",
      },
    ],
    agencyFunding: {
      agency_north: snapshot(),
      agency_south: snapshot({
        agencyId: "agency_south",
        accountId: "billing_account_south",
        status: "active",
        plan: "VIBE",
      }),
    },
    holdAgencyCheckout: true,
  });
  await page.goto("/agency/billing");
  await page
    .getByRole("button", { name: "Activate agency plan", exact: true })
    .click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.fixtureRequests.some((request: { url: string }) =>
          request.url.endsWith("/agency_north/checkout")
        )
      )
    )
    .toBe(true);
  await page.getByLabel("Agency", { exact: true }).selectOption("agency_south");
  await expect(
    page.getByRole("heading", { name: "Agency plan active" })
  ).toBeVisible();
  await page.evaluate(() =>
    window.dispatchEvent(new Event("fixture:release-checkout"))
  );
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.fixtureRequests.some(
          (request: { url: string; end?: number }) =>
            request.url.endsWith("/agency_north/checkout") &&
            request.end !== undefined
        )
      )
    )
    .toBe(true);
  await expect(page).toHaveURL(
    (url) =>
      url.pathname === "/agency/billing" &&
      url.searchParams.get("agency") === "agency_south"
  );
  await expect(page.getByLabel("Agency", { exact: true })).toHaveValue(
    "agency_south"
  );
});

test("manages cancellation for the financial account from its billing page", async ({
  page,
}) => {
  await configure(page, {
    agencyFunding: {
      agency_north: snapshot({ status: "active", plan: "VIBE" }),
    },
  });
  await page.goto("/agency/billing");
  await page
    .getByRole("button", { name: "Cancel subscription", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("agency_north customer workspace");
  await expect(dialog).toContainText("Articles");
  await expect(dialog).toContainText("CMS connections");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByRole("radio", { name: "I am not using it enough" }).check();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page
    .getByRole("button", { name: "Continue without booking", exact: true })
    .click();
  const schedule = page.getByRole("button", {
    name: "Schedule cancellation",
    exact: true,
  });
  await expect(schedule).toBeDisabled();
  await page.getByPlaceholder("CANCEL AND DELETE").fill("CANCEL AND DELETE");
  await schedule.click();
  await expect(
    page.getByRole("button", { name: "Keep subscription", exact: true })
  ).toBeVisible();
  const writes = await page.evaluate(
    () => window.fixtureConfig?.cancellationWrites
  );
  expect(writes?.map((write) => write.path)).toEqual([
    "/v1/agencies/agency_north/billing/cancellation/start",
    "/v1/agencies/agency_north/billing/cancellation/request-agency_north/schedule",
  ]);
});

test("opens the financially authorized agency named in a lifecycle link", async ({
  page,
}) => {
  await configure(page, {
    financialAccounts: [
      {
        agencyId: "agency_north",
        accountId: "billing_account_north",
        name: "North studio",
      },
      {
        agencyId: "agency_south",
        accountId: "billing_account_south",
        name: "South studio",
      },
    ],
    agencyFunding: {
      agency_north: snapshot(),
      agency_south: snapshot({
        agencyId: "agency_south",
        accountId: "billing_account_south",
        status: "active",
        plan: "VIBE",
      }),
    },
  });
  await page.goto("/agency/billing?agency=agency_south");
  await expect(page.getByLabel("Agency", { exact: true })).toHaveValue(
    "agency_south"
  );
  await expect(
    page.getByRole("heading", { name: "Agency plan active", exact: true })
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Activate agency plan", exact: true })
  ).toHaveCount(0);
});

test("does not substitute another account when a billing link is unavailable", async ({
  page,
}) => {
  await configure(page);
  await page.goto("/agency/billing?agency=agency_missing");
  await expect(page.getByRole("alert")).toContainText(
    "requested agency billing account is unavailable"
  );
  await expect(
    page.getByRole("button", { name: "Activate agency plan", exact: true })
  ).toHaveCount(0);
  await page.getByLabel("Agency", { exact: true }).selectOption("agency_north");
  await expect(
    page.getByRole("heading", {
      name: "Activate your agency plan",
      exact: true,
    })
  ).toBeVisible();
  await expect(page).toHaveURL(
    (url) => url.searchParams.get("agency") === "agency_north"
  );
});

const northBrand = {
  id: "brand_north",
  publicSlug: "brand-" + "a".repeat(24),
  displayName: "North Press",
  accentColor: "#214e83",
  logoUrl: null,
  darkLogoUrl: null,
  supportUrl: "https://north.example/help",
  termsUrl: null,
  privacyUrl: "https://north.example/privacy",
  revision: 3,
};
test("shows the published billing identity on return and clears it when the agency changes", async ({
  page,
}, testInfo) => {
  await configure(page, {
    financialAccounts: [
      {
        agencyId: "agency_north",
        accountId: "billing_account_north",
        name: "North studio",
      },
      {
        agencyId: "agency_south",
        accountId: "billing_account_south",
        name: "South studio",
      },
    ],
    agencyFunding: {
      agency_north: snapshot({ brand: northBrand, checkoutPending: true }),
      agency_south: snapshot({
        agencyId: "agency_south",
        accountId: "billing_account_south",
        brand: null,
      }),
    },
  });
  await page.goto("/agency/billing?agency=agency_north&status=processing");
  const brand = page.getByRole("img", { name: "North Press" });
  await expect(brand).toBeVisible();
  await expect(
    page.getByText("Waiting for verified payment confirmation", {
      exact: false,
    })
  ).toBeVisible();
  const help = page
    .getByRole("navigation", { name: "Brand information" })
    .getByRole("link", { name: "Support" });
  await expect(help).toHaveAttribute("href", northBrand.supportUrl);
  await expect(help).toHaveAttribute("rel", "noreferrer");
  await help.focus();
  await expect(help).toBeFocused();
  expect((await help.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth
    )
  ).toBe(true);
  if (process.env.DELULU_FUNDING_SCREENSHOT) {
    await page.screenshot({
      path:
        process.env.DELULU_FUNDING_SCREENSHOT +
        "-" +
        testInfo.project.name +
        ".png",
      fullPage: true,
    });
  }
  await page.getByLabel("Agency", { exact: true }).selectOption("agency_south");
  await expect(
    page.getByRole("button", { name: "Activate agency plan", exact: true })
  ).toBeVisible();
  await expect(brand).toHaveCount(0);
  await expect(help).toHaveCount(0);
  await expect(
    page.getByText("Waiting for verified payment confirmation", {
      exact: false,
    })
  ).toHaveCount(0);
});
for (const field of ["accountId", "agencyId"] as const) {
  test("hides a billing return with a different " + field, async ({ page }) => {
    await configure(page, {
      agencyFunding: {
        agency_north: snapshot({ brand: northBrand, [field]: "other" }),
      },
    });
    await page.goto("/agency/billing?agency=agency_north&status=processing");
    await expect(page.getByRole("alert")).toContainText(
      "Could not load the agency plan"
    );
    await expect(page.getByText("North Press")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Activate agency plan", exact: true })
    ).toHaveCount(0);
  });
}
