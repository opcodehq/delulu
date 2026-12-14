import type { DomainClaim } from "@delulu/client";
import { expect, test } from "@playwright/test";
import { fixtureOrigin } from "../fixture-origin";
import { FIXTURE_NOW } from "../fixture-time";
import { guardFixtureRequests } from "./fixture-guards";

guardFixtureRequests();
const hostname = "clients.north.test";
function claim(name = hostname): DomainClaim {
  return {
    agencyId: "agency_north",
    hostname: name,
    id: crypto.randomUUID(),
    proof: crypto.randomUUID(),
    txtName: "_delulu." + name,
    cnameTarget: "edge.platform.test",
    checkedAt: null,
    verifiedUntil: null,
    revokedAt: null,
    checkFailed: false,
    ownership: false,
    routing: false,
    hostnameActive: false,
    certificateActive: false,
  };
}
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    window.fixtureConfig = {
      agencies: ["north", "south", "member"].map((name) => ({
        id: "agency_" + name,
        name,
        role: name === "member" ? ("member" as const) : ("owner" as const),
        brand: {
          id: "brand_" + name,
          agencyId: "agency_" + name,
          displayName: name,
          accentColor: "#112233",
          revision: 1,
          updatedAt: "2026-10-01T10:00:00Z",
        },
      })),
    };
  });
});
test("owners can verify DNS, recover the list and resolve a lost revoke response without replay", async ({
  page,
}) => {
  const item = claim();
  const calls: string[] = [];
  let exists = false;
  let refresh = 0;
  await page.route(
    fixtureOrigin + "/v1/agencies/*/brand/domains/*",
    async (route) => {
      const req = route.request();
      expect(req.method()).toBe("POST");
      const op = req.url().split("/").at(-1)!;
      const agencyId = req.url().split("/").at(-4)!;
      expect(agencyId).toBe("agency_north");
      calls.push(op);
      const body = req.postDataJSON();
      if (op === "list") {
        expect(body).toEqual({});
        return route.fulfill({
          json: { agencyId, items: exists ? [item] : [], nextCursor: null },
        });
      }
      if (op === "claim") {
        expect(body).toEqual({ hostname });
        exists = true;
        return route.fulfill({ json: item });
      }
      if (op === "refresh") {
        expect(body).toEqual({ id: item.id });
        refresh++;
        Object.assign(item, {
          ownership: true,
          routing: true,
          hostnameActive: true,
          certificateActive: refresh > 1,
          checkedAt: FIXTURE_NOW,
          verifiedUntil:
            refresh > 1
              ? new Date(Date.parse(FIXTURE_NOW) + 300_000).toISOString()
              : null,
        });
        return route.fulfill({ json: item });
      }
      expect(op).toBe("revoke");
      expect(body).toEqual({ id: item.id, action: "REVOKE_DOMAIN" });
      exists = false;
      return route.abort();
    }
  );
  await page.goto("/__domains");
  const panel = page.getByRole("region", { name: "Custom domains" });
  await expect(panel.getByText("No domains added yet.")).toBeVisible();
  const input = panel.getByLabel("Hostname", { exact: true });
  await input.fill(hostname);
  await input.press("Tab");
  const add = panel.getByRole("button", { name: "Add domain" });
  await expect(add).toBeFocused();
  expect((await add.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await add.click();
  await expect(panel.getByText(item.txtName, { exact: true })).toBeVisible();
  await expect(panel.getByText(item.proof, { exact: true })).toBeVisible();
  await expect(
    panel.getByText(item.cnameTarget, { exact: true })
  ).toBeVisible();
  const check = panel.getByRole("button", { name: "Check domain" });
  await check.click();
  await expect(panel.getByText("Waiting for verification")).toBeVisible();
  await expect(panel.getByText("Pending", { exact: true })).toHaveCount(1);
  await check.click();
  await expect(panel.getByText("Verified", { exact: true })).toBeVisible();
  await page.reload();
  await expect(panel.getByText("Verified", { exact: true })).toBeVisible();
  await panel.screenshot({
    path: test.info().outputPath("domain-verified.png"),
    scale: "css",
  });
  await panel.getByRole("button", { name: "Revoke domain" }).click();
  await panel.getByRole("button", { name: "Cancel" }).click();
  expect(calls).not.toContain("revoke");
  await panel.getByRole("button", { name: "Revoke domain" }).click();
  await panel.getByRole("button", { name: "Confirm revocation" }).click();
  await expect(panel.getByRole("alert")).toBeVisible();
  await expect(panel.getByText(item.proof)).toHaveCount(0);
  await panel.getByRole("button", { name: "Reload domains" }).click();
  await expect(panel.getByText("No domains added yet.")).toBeVisible();
  expect(calls.filter((op) => op === "revoke")).toHaveLength(1);
  expect(calls.filter((op) => op === "claim")).toHaveLength(1);
});
test("pages within one agency and hides previous DNS records when switching agencies", async ({
  page,
}) => {
  const first = claim("a".repeat(63) + "." + "b".repeat(63) + ".test");
  const second = {
    ...claim(),
    ownership: true,
    hostnameActive: true,
    routing: true,
    certificateActive: true,
    checkedAt: "2026-01-01T10:00:00Z",
    verifiedUntil: "2026-01-01T10:05:00Z",
  };
  await page.route(
    fixtureOrigin + "/v1/agencies/*/brand/domains/*",
    async (route) => {
      const req = route.request();
      expect(req.url().endsWith("/list")).toBe(true);
      const agencyId = req.url().split("/").at(-4)!;
      const { after } = req.postDataJSON();
      if (agencyId === "agency_south") {
        expect(after).toBeUndefined();
        return route.fulfill({
          json: { agencyId, items: [], nextCursor: null },
        });
      }
      expect(agencyId).toBe("agency_north");
      if (after) {
        expect(after).toBe(first.id);
      }
      return route.fulfill({
        json: {
          agencyId,
          items: [after ? second : first],
          nextCursor: after ? null : first.id,
        },
      });
    }
  );
  await page.goto("/__domains");
  const panel = page.getByRole("region", { name: "Custom domains" });
  await panel.getByRole("button", { name: "More domains" }).click();
  await expect(panel.getByText("Verification expired")).toBeVisible();
  await expect(panel.getByText(first.proof)).toBeVisible();
  expect(
    // The page shell draws a full-width divider outside the section.
    await panel.locator('[data-slot="card"]').evaluate((card) => {
      const bounds = card.getBoundingClientRect();
      return (
        card.scrollWidth <= card.clientWidth + 1 &&
        Array.from(card.querySelectorAll("dd,h3")).every((node) => {
          const box = node.getBoundingClientRect();
          return (
            box.left >= bounds.left - 1 &&
            box.right <= bounds.right + 1 &&
            node.scrollWidth <= node.clientWidth + 1
          );
        })
      );
    })
  ).toBe(true);
  const agency = page.getByLabel("Agency", { exact: true });
  await agency.selectOption("agency_south");
  await expect(panel.getByText("No domains added yet.")).toBeVisible();
  await expect(panel.getByText(first.proof)).toHaveCount(0);
  await agency.selectOption("agency_member");
  await expect(panel).toHaveCount(0);
});

test("rejects a foreign claim and a replaced DNS proof without replaying changes", async ({
  page,
}) => {
  const panel = page.getByRole("region", { name: "Custom domains" });
  const item = claim();
  const foreign = { ...claim(), agencyId: "agency_south" };
  const calls: string[] = [];
  let lists = 0;
  await page.route(
    fixtureOrigin + "/v1/agencies/agency_north/brand/domains/*",
    async (route) => {
      const request = route.request();
      const op = request.url().split("/").at(-1)!;
      calls.push(op);
      if (op === "list") {
        lists++;
        return route.fulfill({
          json: {
            agencyId: "agency_north",
            items: lists === 1 ? [foreign] : lists === 2 ? [] : [item],
            nextCursor: null,
          },
        });
      }
      if (op === "claim") {
        expect(request.postDataJSON()).toEqual({ hostname });
        return route.fulfill({ json: foreign });
      }
      expect(op).toBe("refresh");
      expect(request.postDataJSON()).toEqual({ id: item.id });
      return route.fulfill({ json: { ...item, proof: foreign.proof } });
    }
  );
  await page.goto("/__domains");
  async function recover() {
    await expect(panel.getByRole("alert")).toBeVisible();
    await expect(panel.getByText(foreign.proof)).toHaveCount(0);
    await panel.getByRole("button", { name: "Reload domains" }).click();
  }
  await recover();
  await panel.getByLabel("Hostname", { exact: true }).fill(hostname);
  await panel.getByRole("button", { name: "Add domain" }).click();
  await recover();
  await expect(panel.getByText(item.proof)).toBeVisible();
  await panel.getByRole("button", { name: "Check domain" }).click();
  await recover();
  await expect(panel.getByText(item.proof)).toBeVisible();
  expect(calls).toEqual(["list", "list", "claim", "list", "refresh", "list"]);
});
