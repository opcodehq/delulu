import { expect, test } from "@playwright/test";
import { fixtureOrigin } from "../fixture-origin";
import { guardFixtureRequests, records } from "./fixture-guards";

const REVIEW_QUEUE = /Review queue/;

guardFixtureRequests();

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    window.fixtureConfig = {
      team: { role: "approver", publicShareLinks: false },
      revisionPost: "scheduled",
      pendingReview: true,
      blueskyPost: true,
    };
  });
});

test("a review filter chosen during a pending post read survives the arriving response", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.fixtureConfig = {
      team: { role: "approver", publicShareLinks: false },
      revisionPost: "scheduled",
      pendingReview: true,
      holdPostList: true,
    };
  });
  await page.goto("/posts");
  await expect
    .poll(() => page.evaluate(() => typeof window.releaseFixturePostList))
    .toBe("function");
  const filter = page.getByRole("combobox");
  await filter.click();
  await page.getByRole("option", { name: REVIEW_QUEUE }).click();
  await expect(filter).toContainText("Review queue");
  await page.evaluate(() => window.releaseFixturePostList?.());
  await expect(
    page.getByRole("button", { name: "Approve", exact: true })
  ).toBeVisible();
  await expect(filter).toContainText("Review queue");
  await expect(page).toHaveURL(`${fixtureOrigin}/posts?status=review`);
});

test("approval previews the selected publication and submits the viewed revision", async ({
  page,
}) => {
  await page.goto("/posts");
  await page.getByRole("combobox").filter({ hasText: "Draft" }).click();
  await page.getByRole("option", { name: REVIEW_QUEUE }).click();
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Approve post" });
  await expect(
    dialog.getByText("Scheduled caption", { exact: true })
  ).toBeVisible();
  await expect(
    dialog.getByText("New draft caption", { exact: true })
  ).toHaveCount(0);
  await expect(
    dialog.locator("time[datetime='2099-01-01T12:00:00.000Z']")
  ).toBeVisible();
  await expect(dialog.getByText("Selected link card")).toBeVisible();
  await expect(
    dialog.getByRole("link", { name: "https://example.test/story" })
  ).toHaveAttribute("href", "https://example.test/story");
  await expect(dialog.getByText("Quoting", { exact: true })).toBeVisible();
  await expect(
    dialog.getByRole("link", {
      name: "at://did:plc:u5cwb2mwiv2bfq53cjufe6yn/app.bsky.feed.post/test",
    })
  ).toHaveAttribute(
    "href",
    "https://bsky.app/profile/did:plc:u5cwb2mwiv2bfq53cjufe6yn/post/test"
  );
  await dialog.getByLabel("Comment (optional)").fill("Ready to publish");
  await dialog.getByRole("button", { name: "Approve", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() => window.fixtureConfig?.reviewWrites?.length ?? 0)
    )
    .toBe(1);
  expect(await page.evaluate(() => window.fixtureConfig?.reviewWrites)).toEqual(
    [
      {
        action: "approve",
        expectedRevisionId: "post_revision_000000000002",
        comment: "Ready to publish",
      },
    ]
  );
});

for (const choice of ["publish_now", "reschedule", "immediate"] as const) {
  test(`review timing for ${choice} preserves the selected revision`, async ({
    page,
  }) => {
    await page.addInitScript(
      (timing) => {
        window.fixtureConfig = {
          team: { role: "approver", publicShareLinks: false },
          revisionPost: "scheduled",
          pendingReview: true,
          reviewTiming: timing,
        };
      },
      choice === "immediate" ? ("immediate" as const) : ("missed" as const)
    );
    await page.goto("/posts");
    await page.getByRole("combobox").filter({ hasText: "Draft" }).click();
    await page.getByRole("option", { name: REVIEW_QUEUE }).click();
    const open = page
      .getByRole("button", { name: "Approve", exact: true })
      .first();
    await open.click();
    const dialog = page.getByRole("dialog", { name: "Approve post" });
    const confirm = dialog.getByRole("button", {
      name: "Approve",
      exact: true,
    });
    if (choice === "immediate") {
      await expect(
        dialog.getByText("Publishes immediately on approval")
      ).toBeVisible();
      await expect(dialog.getByRole("radio")).toHaveCount(0);
    } else {
      await expect(dialog.getByText("Missed scheduled time")).toBeVisible();
      await expect(confirm).toBeDisabled();
      await dialog.getByLabel("Publish now").check();
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await open.click();
      await expect(confirm).toBeDisabled();
      if (choice === "reschedule") {
        await dialog.getByLabel("Reschedule").check();
        const time = dialog.getByLabel("New time (UTC)");
        await time.fill("2020-01-01T09:00");
        await expect(confirm).toBeDisabled();
        await time.fill("2099-05-07T11:45");
        await page.screenshot({
          path: test.info().outputPath("missed-slot.png"),
        });
      } else {
        await dialog.getByLabel("Publish now").check();
      }
    }
    await confirm.click();
    await expect
      .poll(() => page.evaluate(() => window.fixtureConfig?.reviewWrites))
      .toEqual([
        {
          action: "approve",
          expectedRevisionId: "post_revision_000000000002",
          ...(choice === "immediate" ? {} : { missedSlot: choice }),
          ...(choice === "reschedule"
            ? { scheduledAt: "2099-05-07T11:45:00.000Z" }
            : {}),
        },
      ]);
  });
}

test("a replaced selection disables confirmation until it is reviewed again", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.fixtureConfig = {
      team: { role: "approver", publicShareLinks: false },
      revisionPost: "scheduled",
      pendingReview: true,
      reviewSelectionChanged: true,
    };
  });
  await page.goto("/posts");
  await page.getByRole("combobox").filter({ hasText: "Draft" }).click();
  await page.getByRole("option", { name: REVIEW_QUEUE }).click();
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Approve post" });
  await expect(dialog).toContainText("The selected revision changed.");
  await expect(
    dialog.getByRole("button", { name: "Approve", exact: true })
  ).toBeDisabled();
  expect(
    await page.evaluate(() => window.fixtureConfig?.reviewWrites ?? [])
  ).toEqual([]);
});

for (const { platform, lines } of [
  {
    platform: "Pinterest",
    lines: [
      "Pinterest board 222",
      "Section 333",
      "Pin link · https://shop.example.test/vase",
    ],
  },
  { platform: "Snapchat", lines: ["Snapchat Spotlight · fr_CA"] },
]) {
  test(`approval shows the ${platform} publishing settings`, async ({
    page,
  }) => {
    await page.addInitScript((provider) => {
      window.fixtureConfig = {
        team: { role: "approver", publicShareLinks: false },
        revisionPost: "scheduled",
        pendingReview: true,
        pinterestPost: provider === "Pinterest",
        snapchatPost: provider === "Snapchat",
      };
    }, platform);
    await page.goto("/posts");
    await page.getByRole("combobox").filter({ hasText: "Draft" }).click();
    await page.getByRole("option", { name: REVIEW_QUEUE }).click();
    await page.getByRole("button", { name: "Approve", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Approve post" });
    for (const line of lines) {
      await expect(dialog.getByText(line)).toBeVisible();
    }
  });
}

for (const topic of ["STANDARD", "EVENT", "OFFER"] as const) {
  test(`Business Profile approval shows the selected ${topic} fields only`, async ({
    page,
  }) => {
    await page.addInitScript((businessReview) => {
      window.fixtureConfig = {
        team: {
          role: businessReview === "EVENT" ? "owner" : "approver",
          publicShareLinks: false,
        },
        revisionPost: "scheduled",
        pendingReview: true,
        businessReview,
      };
    }, topic);
    await page.goto("/posts");
    await page.getByRole("combobox").filter({ hasText: "Draft" }).click();
    await page.getByRole("option", { name: REVIEW_QUEUE }).click();
    await page.getByRole("button", { name: "Approve", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Approve post" });
    const field = (text: string) => dialog.getByText(text, { exact: true });
    await expect(field("Connection · connection_bakery")).toBeVisible();
    await expect(field("Language · en-GB")).toBeVisible();
    if (topic === "EVENT") {
      await expect(field("Main Bakery · locations/123")).toBeVisible();
    } else {
      expect(
        (await records(page)).some((r) => r.url.includes("/connections"))
      ).toBe(false);
    }
    await expect(field("Open day")).toHaveCount(topic === "STANDARD" ? 0 : 1);
    await expect(
      field("Location time · 2027-05-01 10:00 – 2027-05-01 16:00")
    ).toHaveCount(topic === "STANDARD" ? 0 : 1);
    await expect(
      field("Sign up · https://bakery.example.test/rsvp")
    ).toHaveCount(topic === "OFFER" ? 0 : 1);
    for (const text of [
      "Coupon · BREAD",
      "Redeem · https://bakery.example.test/redeem",
      "One per customer",
    ]) {
      await expect(field(text)).toHaveCount(topic === "OFFER" ? 1 : 0);
    }
    await page.screenshot({
      path: test.info().outputPath("business-review.png"),
    });
  });
}

test("shows the Farcaster destination before approval", async ({ page }) => {
  await page.addInitScript(() => {
    window.fixtureConfig = {
      team: { role: "approver", publicShareLinks: false },
      revisionPost: "scheduled",
      pendingReview: true,
      farcasterPost: true,
    };
  });
  await page.goto("/posts?status=review");
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(
    page
      .getByRole("dialog", { name: "Approve post" })
      .getByText("Farcaster channel · garden")
  ).toBeVisible();
});

for (const [kind, twitterReview] of [
  [
    "reply",
    {
      replyRestriction: "mentioned",
      replyToTweetId:
        "https://twitter.com/studio/status/1987654321098765432?s=20",
    },
  ],
  [
    "quote",
    { replyRestriction: "verified", quoteTweetId: "1987654321098765432" },
  ],
  [
    "poll",
    {
      replyRestriction: "subscribers",
      poll: { options: ["Early morning", "After lunch"], durationMinutes: 90 },
    },
  ],
  [
    "article",
    {
      replyRestriction: "everyone",
      format: "article",
      articleTitle: "Selected workshop notes",
    },
  ],
] as const) {
  test(`approval shows the selected X ${kind} settings`, async ({
    page,
  }, info) => {
    await page.addInitScript((selected) => {
      window.fixtureConfig = {
        team: { role: "approver", publicShareLinks: false },
        revisionPost: "scheduled",
        pendingReview: true,
        twitterReview: selected,
      };
    }, twitterReview);
    await page.goto("/posts?status=review");
    await page.getByRole("button", { name: "Approve", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Approve post" });
    await expect(dialog.getByText("Scheduled caption")).toBeVisible();
    await expect(dialog.getByText("Everyone can reply")).toHaveCount(0);
    if (kind === "reply" || kind === "quote") {
      const title = kind === "reply" ? "Reply to" : "Quote";
      const link = dialog.getByRole("link", {
        name: title + " X post 1987654321098765432",
      });
      await expect(link).toHaveAttribute(
        "href",
        "https://x.com/i/status/1987654321098765432"
      );
      await expect(link).toHaveAttribute("rel", "noopener noreferrer");
      await link.focus();
      await expect(link).toBeFocused();
      // The dialog scales from 95% while opening. Measure the rendered
      // target once it reaches its full size, including on a slow runner.
      await expect
        .poll(async () => (await link.boundingBox())?.height)
        .toBeGreaterThanOrEqual(44);
      await expect(
        dialog.getByText(
          kind === "reply"
            ? "Only accounts you mention can reply"
            : "Verified accounts can reply"
        )
      ).toBeVisible();
    } else if (kind === "poll") {
      await expect(
        dialog.getByText("Only subscribers can reply")
      ).toBeVisible();
      await expect(dialog.getByRole("listitem")).toHaveText([
        "Early morning",
        "After lunch",
      ]);
      await expect(
        dialog.getByText("Poll duration · 90 minutes")
      ).toBeVisible();
    } else {
      await expect(
        dialog.getByText("X Article · Selected workshop notes")
      ).toBeVisible();
      await expect(dialog.getByRole("link")).toHaveCount(0);
    }
    await expect(dialog.getByText("New draft caption")).toHaveCount(0);
    await page.screenshot({
      path: `../../.context/x-approval-${kind}-${info.project.name}.png`,
    });
  });
}

for (const mode of ["multiple", "missing"] as const) {
  test(`review maps destination captions with ${mode} groups`, async ({
    page,
  }, info) => {
    await page.addInitScript((reviewGroups) => {
      window.fixtureConfig = {
        team: { role: "approver", publicShareLinks: false },
        revisionPost: "scheduled",
        pendingReview: true,
        reviewGroups,
      };
    }, mode);
    await page.goto("/posts?status=review");
    await page.getByRole("button", { name: "Approve", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Approve post" });
    const approve = dialog.getByRole("button", {
      name: "Approve",
      exact: true,
    });
    if (mode === "missing") {
      await expect(
        dialog.getByText("Selected content is missing")
      ).toBeVisible();
      await expect(approve).toBeDisabled();
    } else {
      const groups = dialog.getByRole("group", { name: "Publication content" });
      await expect(groups).toHaveCount(2);
      const x = groups.filter({ hasText: "connection_x" });
      const linkedin = groups.filter({ hasText: "connection_linkedin" });
      await expect(x.getByText("Scheduled caption")).toBeInViewport({
        ratio: 1,
      });
      await expect(x.getByText("Company announcement")).toHaveCount(0);
      await expect(linkedin.getByText("Company announcement")).toBeInViewport({
        ratio: 1,
      });
      await expect(linkedin.getByText("Scheduled caption")).toHaveCount(0);
      await expect(approve).toBeEnabled();
    }
    await expect(dialog.getByText("New draft caption")).toHaveCount(0);
    await expect(dialog.getByText("Unused caption")).toHaveCount(0);
    await page.screenshot({
      path: `../../.context/dispatch-groups-${mode}-${info.project.name}.png`,
    });
  });
}

for (const mismatch of ["workspace", "post", "unversioned"] as const) {
  test(`blocks an unverified review (${mismatch})`, async ({ page }) => {
    await page.addInitScript((reviewSelectionChanged) => {
      window.fixtureConfig = {
        team: { role: "approver", publicShareLinks: false },
        revisionPost: "scheduled",
        pendingReview: true,
        reviewSelectionChanged,
      };
    }, mismatch);
    await page.goto("/posts?status=review");
    const approve = page.getByRole("button", { name: "Approve", exact: true });
    if (mismatch === "unversioned") {
      await expect(approve).toBeDisabled();
      await expect(
        page.getByRole("button", { name: "Decline", exact: true })
      ).toBeDisabled();
    } else {
      await approve.click();
      const dialog = page.getByRole("dialog", { name: "Approve post" });
      await expect(dialog).toContainText("The selected revision changed.");
      await expect(dialog.getByText("Scheduled caption")).toHaveCount(0);
      await expect(
        dialog.getByRole("button", { name: "Approve", exact: true })
      ).toBeDisabled();
    }
    expect(
      await page.evaluate(() => window.fixtureConfig?.reviewWrites ?? [])
    ).toEqual([]);
  });
}
