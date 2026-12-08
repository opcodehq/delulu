import { expect, test } from "@playwright/test";
import { guardFixtureRequests } from "./fixture-guards";

guardFixtureRequests();
const invitationLinkPattern = /\/agency\/invitations\?token=a{64}$/;
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    window.fixtureConfig = {
      agencies: [
        {
          id: "agency_north",
          name: "North studio",
          role: "owner",
          brand: {
            id: "brand_north",
            agencyId: "agency_north",
            displayName: "North",
            accentColor: "#123456",
            revision: 1,
            updatedAt: "2026-12-08T00:00:00.000Z",
          },
        },
      ],
    };
  });
});

test("creates an agency customer and issues an explicit selected Member invitation", async ({
  page,
}) => {
  await page.goto("/agency/customers");
  await expect(page.getByText("No customers yet.")).toBeVisible();
  await expect(page.getByRole("status")).toContainText(
    "Customers do not need to buy a personal plan"
  );
  await page
    .getByLabel("Customer name")
    .fill("Customer with a long client-facing name");
  const create = page.getByRole("button", {
    name: "Create customer",
    exact: true,
  });
  expect((await create.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await create.click();
  await expect(
    page.getByRole("list").getByText("Customer with a long client-facing name")
  ).toBeVisible();
  await page.getByLabel("Recipient email").fill("client@example.test");
  await expect(page.getByLabel("Customer role")).toHaveValue("editor");
  await expect(page.getByLabel("Customer scope")).toHaveValue("selected");
  await page
    .getByRole("checkbox", { name: "Customer with a long client-facing name" })
    .check();
  await page.getByRole("button", { name: "Create invitation link" }).click();
  await expect(
    page.getByRole("textbox", { name: "Invitation link" })
  ).toHaveValue(invitationLinkPattern);
  const writes = await page.evaluate(
    () => window.fixtureConfig?.customerWrites
  );
  expect(writes).toEqual([
    {
      method: "POST",
      path: "/v1/agencies/agency_north/customers",
      body: {
        name: "Customer with a long client-facing name",
        idempotencyKey: expect.any(String),
        grantCreatorAccess: true,
      },
    },
    {
      method: "POST",
      path: "/v1/agencies/agency_north/customer-invitations",
      body: {
        email: "client@example.test",
        role: "editor",
        scope: "selected",
        workspaceIds: ["workspace_customer1"],
      },
    },
  ]);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth
    )
  ).toBe(true);
  await page.screenshot({
    path: test.info().outputPath("agency-customers.png"),
    fullPage: true,
  });
});

test("keeps brand members read only and isolates form state between agencies", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const config = window.fixtureConfig!;
    config.agencies!.push({
      ...config.agencies![0]!,
      id: "agency_south",
      name: "South studio",
      role: "member",
    });
  });
  await page.goto("/agency/customers");
  await page.getByLabel("Customer name").fill("Unsaved customer");
  await page.getByLabel("Agency", { exact: true }).selectOption("agency_south");
  await expect(
    page.getByText("An agency owner or administrator manages customer access.")
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Create customer", exact: true })
  ).toHaveCount(0);
  await page.getByLabel("Agency", { exact: true }).selectOption("agency_north");
  await expect(page.getByLabel("Customer name")).toHaveValue("");
});

test("recovers customer list errors and revokes invitations separately from grants", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.assign(window.fixtureConfig!, {
      failures: { "/customers": 1 },
      customerInvitationsByAgency: {
        agency_north: [
          {
            id: "invite_pending",
            email: "pending@example.test",
            role: "approver",
            scope: "all",
            workspaceIds: [],
            expiresAt: "2027-01-01T00:00:00.000Z",
            acceptedAt: null,
            revokedAt: null,
          },
        ],
      },
      customerAccessByAgency: {
        agency_north: [
          {
            id: "member_access",
            userId: "user_client",
            displayName: "Client reviewer",
            role: "approver",
            scope: "all",
            workspaceIds: [],
            revokedAt: null,
          },
        ],
      },
    });
  });
  await page.goto("/agency/customers");
  await page.getByRole("button", { name: "Retry customers" }).click();
  await expect(page.getByText("No customers yet.")).toBeVisible();
  await page
    .getByRole("button", { name: "Revoke invitation for pending@example.test" })
    .click();
  await expect(
    page.getByText("pending@example.test · approver · Revoked")
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Revoke approver access" })
  ).toBeVisible();
  await page.getByRole("button", { name: "Revoke approver access" }).click();
  await expect(
    page.getByText("Client reviewer · approver · All customers · Revoked")
  ).toBeVisible();
});

test("accepts only on explicit action and reports recipient errors without losing the link", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.fixtureConfig!.invitationRecipientDenied = true;
  });
  await page.goto(`/agency/invitations?token=${"a".repeat(64)}`);
  expect(
    await page.evaluate(() => window.fixtureConfig?.customerWrites ?? [])
  ).toEqual([]);
  await page
    .getByRole("button", { name: "Accept invitation", exact: true })
    .click();
  await expect(page.getByRole("alert")).toContainText("verified email address");
  expect(page.url()).toContain("token=");
  await page.evaluate(() => {
    window.fixtureConfig!.invitationRecipientDenied = false;
  });
  await page
    .getByRole("button", { name: "Accept invitation", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Invitation accepted" })
  ).toBeVisible();
  expect(page.url()).not.toContain("token=");
});
