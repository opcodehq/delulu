import { expect, test } from "@playwright/test";
import { guardFixtureRequests, records } from "./fixture-guards";

guardFixtureRequests();
const noPublicLink = /Studio tour|Unlinked photo/;
test("account activity keeps reported zeros and gaps through weekly grouping", async ({
  page,
}) => {
  await page.goto("/__charts");
  await page.getByText("View engagement data").click();
  const rows = page.locator('[data-slot="chart-data"] tbody tr');
  await expect(rows).toHaveCount(30);
  await expect(
    rows.first().getByRole("cell", { name: "0", exact: true })
  ).toBeVisible();
  await expect(rows.nth(8)).toContainText("—");
  await page.getByRole("tab", { name: "Weekly" }).click();
  await expect(rows).toHaveCount(5);
  await expect(
    page.getByRole("columnheader", { name: "Average daily reach" })
  ).toBeVisible();
  await expect(rows.first().getByRole("cell").nth(2)).toHaveText("64");
  await expect(rows.nth(1).getByRole("cell").nth(2)).toHaveText("—");
  await expect(rows.last().getByRole("cell").nth(2)).toHaveText("268");
});

test("switches from UTC Instagram insights to Pacific YouTube reports and back", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.fixtureConfig = { connections: true };
  });
  await page.goto("/analytics");
  const account = page.getByRole("combobox", { name: "Reporting account" });
  await account.click();
  await page.getByRole("option", { name: "Instagram" }).click();
  await expect(account).toContainText("Instagram");
  await account.click();
  await page.getByRole("option", { name: "YouTube" }).click();
  await expect(
    page
      .getByText("Subscribers gained", { exact: true })
      .filter({ visible: true })
  ).toBeVisible();
  await expect(page.getByText("Pacific time")).toBeVisible();
  await expect(
    page.getByRole("link", { name: "A channel update" })
  ).toHaveAttribute("href", "https://www.youtube.com/watch?v=report");
  await expect(page.getByText("Reel", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Profile Views", { exact: true })).toHaveCount(0);
  await account.click();
  await page.getByRole("option", { name: "Instagram" }).click();
  await expect(page.getByText("(exclusive), UTC")).toBeVisible();
  await expect(page.getByText("A channel update")).toHaveCount(0);
});

test("Threads shows profile views and period interactions without unsupported account metrics", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.fixtureConfig = { connections: true, reportingAccounts: true };
  });
  await page.goto("/analytics");
  await page.getByRole("combobox", { name: "Reporting account" }).click();
  await page.getByRole("option", { name: "Threads" }).click();
  await expect(
    page.getByText("Threads reports daily profile views", { exact: false })
  ).toBeVisible();
  await expect(
    page.getByText("17", { exact: true }).filter({ visible: true }).first()
  ).toBeVisible();
  await expect(
    page.getByText("Lifetime interactions among the 10 most recent posts")
  ).toBeVisible();
  await expect(page.getByText("Reach", { exact: true })).toHaveCount(0);
  await expect(
    page.getByText("Subscribers gained", { exact: true })
  ).toHaveCount(0);
});

test("Pinterest separates organic impressions from video views", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.fixtureConfig = { connections: true, reportingAccounts: true };
  });
  await page.goto("/analytics");
  await page.getByRole("combobox", { name: "Reporting account" }).click();
  await page.getByRole("option", { name: "Pinterest" }).click();
  await expect(
    page.getByText("Top 10 Pins by organic engagements in the selected period")
  ).toBeVisible();
  await expect(
    page
      .getByText("Impressions", { exact: true })
      .filter({ visible: true })
      .first()
  ).toBeVisible();
  await expect(
    page
      .getByText("Engagements", { exact: true })
      .filter({ visible: true })
      .first()
  ).toBeVisible();
  await expect(page.getByText("Profile Views", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Reach", { exact: true })).toHaveCount(0);
});

test("Facebook distinguishes daily Page engagement from lifetime post reactions", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.fixtureConfig = { connections: true, reportingAccounts: true };
  });
  await page.goto("/analytics");
  await page.getByRole("combobox", { name: "Reporting account" }).click();
  await page.getByRole("option", { name: "Facebook" }).click();
  await expect(
    page.getByText(
      "Lifetime reactions among the 10 most recent published Page posts"
    )
  ).toBeVisible();
  await expect(
    page.getByText("New follows", { exact: true }).filter({ visible: true })
  ).toBeVisible();
  await expect(
    page.getByText(
      "Page content views include Stories and ads. Individual Story metrics are unavailable here.",
      { exact: false }
    )
  ).toBeVisible();
  const post = page.getByRole("link", { name: "Bakery launch" });
  await expect(post).toHaveAttribute(
    "href",
    "https://www.facebook.com/103/posts/456"
  );
  await expect(post).toContainText("Reactions 5");
});

for (const { platform, summary, caption, permalink } of [
  {
    platform: "Bluesky",
    summary: "Lifetime likes, replies, reposts and quotes",
    caption: "Sky update",
    permalink:
      "https://bsky.app/profile/did:plc:abcdefghijklmnopqrstuvwx/post/first",
  },
  {
    platform: "Farcaster",
    summary: "Lifetime likes, replies and recasts",
    caption: "Cast update",
    permalink: "https://farcaster.xyz/~/conversations/0x" + "a".repeat(40),
  },
]) {
  test(`${platform} shows lifetime workspace interactions and the original delivery`, async ({
    page,
  }) => {
    await page.addInitScript((name) => {
      window.fixtureConfig = {
        connections: true,
        blueskyPost: name === "Bluesky",
      };
      if (name === "Farcaster") {
        sessionStorage.setItem("fixtureFarcaster", "42");
      }
    }, platform);
    await page.goto("/analytics");
    await page.getByRole("combobox", { name: "Reporting account" }).click();
    await page.getByRole("option", { name: platform }).click();
    await expect(
      page.getByText(summary, {
        exact: false,
      })
    ).toBeVisible();
    const link = page.getByRole("link", { name: caption });
    await expect(link).toHaveAttribute("href", permalink);
    await expect(link).toContainText("Interactions 6");
    await expect(page.getByText("No data available yet")).toHaveCount(0);
    await page.getByText("View engagement data").click();
    await expect(
      page.getByRole("columnheader", { name: "Lifetime interactions" })
    ).toBeVisible();
    await expect(
      page
        .locator('[data-slot="chart-data"] tbody tr')
        .first()
        .getByRole("cell")
        .last()
    ).toHaveText("6");
    await expect(page.getByText("Profile Views", { exact: true })).toHaveCount(
      0
    );
  });
}

test("LinkedIn distinguishes account impressions from workspace delivery rankings", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.fixtureConfig = { connections: true, reportingAccounts: true };
  });
  await page.goto("/analytics");
  const account = page.getByRole("combobox", { name: "Reporting account" });
  await account.click();
  await page.getByRole("option", { name: "LinkedIn" }).click();
  await expect(
    page.getByText(
      "Lifetime interactions on the five most recent posts published through this workspace"
    )
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "LinkedIn post" })
  ).toHaveAttribute(
    "href",
    "https://www.linkedin.com/feed/update/urn:li:share:123/"
  );
  await expect(
    page
      .getByText("Impressions", { exact: true })
      .filter({ visible: true })
      .first()
  ).toBeVisible();
  await expect(page.getByText("Reach", { exact: true })).toHaveCount(0);
});

test("X labels the timeline sample and links to period results", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.fixtureConfig = { connections: true, reportingAccounts: true };
  });
  await page.goto("/analytics");
  const account = page.getByRole("combobox", { name: "Reporting account" });
  await expect(account).not.toContainText("X (Twitter)");
  await account.click();
  await page.getByRole("option", { name: "X (Twitter)" }).click();
  await expect(
    page.getByText(
      "Period engagements on up to 100 recent X posts, excluding reposts"
    )
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Team update" })).toHaveAttribute(
    "href",
    "https://x.com/i/status/123"
  );
  await expect(
    page
      .getByText("Impressions", { exact: true })
      .filter({ visible: true })
      .first()
  ).toBeVisible();
  await expect(page.getByText("Reach", { exact: true })).toHaveCount(0);
});

test("Google locations show profile actions without a post leaderboard", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.fixtureConfig = { connections: true, reportingAccounts: true };
  });
  await page.goto("/analytics");
  await page.getByRole("combobox", { name: "Reporting account" }).click();
  await page.getByRole("option", { name: "Google Business Profile" }).click();
  await expect(
    page.getByText("Impressions combine Maps and Search", { exact: false })
  ).toBeVisible();
  await expect(
    page
      .getByText("Engagements", { exact: true })
      .filter({ visible: true })
      .first()
  ).toBeVisible();
  await expect(page.getByText("No post data yet", { exact: true })).toHaveCount(
    0
  );
  await expect(page.getByText("Reach", { exact: true })).toHaveCount(0);
});

test("TikTok labels lifetime video totals by publish date", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.fixtureConfig = { connections: true, reportingAccounts: true };
  });
  await page.goto("/analytics");
  await page.getByRole("combobox", { name: "Reporting account" }).click();
  await page.getByRole("option", { name: "TikTok" }).click();
  await expect(
    page.getByText("Videos by publication date", { exact: true })
  ).toBeVisible();
  await expect(
    page
      .getByText("Lifetime views", { exact: true })
      .filter({ visible: true })
      .first()
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Video update" })
  ).toHaveAttribute("href", "https://www.tiktok.com/@example/video/987");
  await expect(page.getByText("Reach", { exact: true })).toHaveCount(0);
});

test("downloads the selected report including comparison dates and post receipts", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.fixtureConfig = { connections: true, reportingAccounts: true };
  });
  await page.goto("/analytics");
  const accounts = page.getByRole("combobox", { name: "Reporting account" });
  await accounts.click();
  await page.getByRole("option", { name: "Instagram" }).click();
  const button = page.getByRole("button", { name: "Export CSV" });
  await expect(button).toBeEnabled();
  await accounts.click();
  await page.getByRole("option", { name: "LinkedIn" }).click();
  await expect(page.getByRole("link", { name: "LinkedIn post" })).toBeVisible();
  await expect(button).toBeEnabled();
  if ((page.viewportSize()?.width ?? 0) < 768) {
    expect((await button.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth
      )
    ).toBe(true);
  }
  const download = page.waitForEvent("download");
  await button.click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("linkedin-insights-2026-10-02.csv");
  const stream = await file.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(chunk);
  }
  const csv = Buffer.concat(chunks).toString("utf8");
  expect(csv).toContain("workspace_a,connection_linkedin,LINKEDIN,UTC,");
  expect(csv).toContain(",current,day,2026-10-02,2026-10-03,2026-10-02,34,8,");
  expect(csv).toContain(",previous,total,2026-10-01,2026-10-02,");
  expect(csv).toContain("urn:li:share:123,post_a,target_a,");
  expect(csv).not.toContain("connection_insta0000001");
});

test("explains missing totals alongside measured zeros for the selected account", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.fixtureConfig = { connections: true, reportingAccounts: true };
  });
  await page.goto("/analytics");
  const account = page.getByRole("combobox", { name: "Reporting account" });
  await account.click();
  await page.getByRole("option", { name: "Pinterest" }).click();
  const toggle = page.getByText("Report details", { exact: true });
  await expect(toggle).toBeVisible();
  const reads = async () =>
    (await records(page)).filter((item) => item.url.includes("/insights"))
      .length;
  const before = await reads();
  await toggle.focus();
  await page.keyboard.press("Enter");
  const details = page.getByRole("region", { name: "Report details" });
  await expect(details).toBeVisible();
  await expect(details).toContainText("2026-10-01");
  await expect(details).toContainText("90 days");
  await expect(details).toContainText("Account history starts on 2026-07-05.");
  await expect(details).toContainText("1 hour");
  await expect(details).toContainText("UTC");
  await expect(details).toContainText("Refresh failed");
  await expect(details.locator("time")).toHaveAttribute(
    "datetime",
    "2026-10-02T08:00:00.000Z"
  );
  expect((await toggle.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  expect(await reads()).toBe(before);
  const engagements = details.getByRole("group", {
    name: "Organic Pin engagements",
  });
  await expect(engagements.getByText("0", { exact: true })).toBeVisible();
  await expect(engagements).toContainText("Outside available history");
  await expect(
    details.getByRole("group", { name: "Organic Pin impressions" })
  ).toContainText("Incomplete period");
  await expect(details).not.toContainText("Unavailable");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth
    )
  ).toBe(true);
  await account.click();
  await page.getByRole("option", { name: "Instagram" }).click();
  await expect(page.getByText("Organic Pin engagements")).toHaveCount(0);
  await toggle.click();
  await expect(details).toContainText(
    "Unique reach cannot be added across days"
  );
  await expect(details).toContainText("Not reported");
  await expect(details).not.toContainText("Refresh failed");
});

test("later account pages are selectable for reporting and composing", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.fixtureConfig = { connections: true, pagedAccounts: true };
  });
  const offsets = async () =>
    (await records(page))
      .filter((r) => r.url.includes("/connections?"))
      .map(
        (r) =>
          new URL(r.url, "http://localhost").searchParams.get("offset") ?? "0"
      );
  await page.goto("/analytics");
  const account = page.getByRole("combobox", { name: "Reporting account" });
  await expect(account).toContainText("Instagram");
  await account.click();
  await page.getByRole("option", { name: "YouTube" }).click();
  await expect(page.getByText("A channel update")).toBeVisible();
  expect(await offsets()).toEqual(["0", "100"]);
  await page.goto("/post");
  await expect(page.getByRole("heading", { name: "Channels" })).toContainText(
    "0 of 102"
  );
  const channel = page.getByRole("button", {
    name: "Swaraj Human",
    exact: true,
  });
  await channel.click();
  await expect(channel).toHaveAttribute("aria-pressed", "true");
  expect(await offsets()).toEqual(["0", "100"]);
});

test("delivery receipts expose exact IDs and use report dates without placeholder links", async ({
  page,
}, info) => {
  await page.addInitScript(() => {
    window.fixtureConfig = { connections: true, reportingAccounts: true };
  });
  await page.goto("/analytics");
  const account = page.getByRole("combobox", { name: "Reporting account" });
  await account.click();
  await page.getByRole("option", { name: "Instagram" }).click();
  await expect(page.getByText("Studio tour")).toBeVisible();
  await expect(page.getByRole("link", { name: noPublicLink })).toHaveCount(0);
  const toggle = page.getByText("Delivery receipt", { exact: true });
  await expect(toggle).toHaveCount(1);
  expect((await toggle.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  const before = (await records(page)).length;
  await toggle.focus();
  await page.keyboard.press("Enter");
  const receipt = page.getByRole("region", { name: "Delivery receipt" });
  await expect(receipt).toContainText("1789");
  await expect(receipt).toContainText("post_fixture0001");
  await expect(receipt).toContainText("target_fixture0001");
  await expect(
    receipt.getByRole("link", { name: "Open workspace post" })
  ).toHaveAttribute("href", "/post/post_fixture0001");
  expect((await records(page)).length).toBe(before);
  await receipt.scrollIntoViewIfNeeded();
  await page.screenshot({
    path: "../../.context/insights-receipt-" + info.project.name + ".png",
  });
  await account.click();
  await page.getByRole("option", { name: "YouTube" }).click();
  await expect(
    page.getByRole("link", { name: "A channel update" })
  ).toContainText("Oct 1, 2026");
  await expect(toggle).toHaveCount(0);
  await expect(page.getByText("target_fixture0001")).toHaveCount(0);
});

for (const key of ["workspaceId", "connectionId", "windowDays"] as const) {
  test(`does not show or export another report when ${key} differs`, async ({
    page,
  }) => {
    await page.addInitScript((mismatchedReport) => {
      window.fixtureConfig = {
        connections: true,
        reportingAccounts: true,
        mismatchedReport,
      };
    }, key);
    await page.goto("/analytics");
    const account = page.getByRole("combobox", { name: "Reporting account" });
    await account.click();
    await page.getByRole("option", { name: "LinkedIn" }).click();
    const button = page.getByRole("button", { name: "Export CSV" });
    await expect(page.getByText("Unable to load data")).toBeVisible();
    await expect(button).toBeDisabled();
    await expect(page.getByRole("link", { name: "LinkedIn post" })).toHaveCount(
      0
    );
    await expect(page.getByText("Report details", { exact: true })).toHaveCount(
      0
    );
    await page.evaluate(() => {
      if (window.fixtureConfig) {
        window.fixtureConfig.mismatchedReport = undefined;
      }
    });
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(
      page.getByRole("link", { name: "LinkedIn post" })
    ).toBeVisible();
    await expect(button).toBeEnabled();
  });
}
