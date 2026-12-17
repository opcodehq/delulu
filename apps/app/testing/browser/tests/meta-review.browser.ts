import { expect, test } from "@playwright/test";
import type { FixtureConfig } from "../fixtures";
import { guardFixtureRequests } from "./fixture-guards";

guardFixtureRequests();
const attachment = { id: "media_video1234567" };
const story = [{ text: "", media: [attachment] }];
const cases: {
  name: string;
  publication: NonNullable<FixtureConfig["reviewPublication"]>;
  lines: string[];
  absent: string;
}[] = [
  {
    name: "Instagram Story",
    publication: {
      connectionId: "connection_instagram",
      settings: {
        platform: "INSTAGRAM",
        values: {
          shareToStory: true,
          shareToFeed: false,
          trialReels: false,
          graduationStrategy: "MANUAL",
        },
      },
      segments: story,
    },
    lines: ["Instagram Story"],
    absent: "Trial Reel",
  },
  {
    name: "automatic Trial Reel",
    publication: {
      connectionId: "connection_instagram",
      settings: {
        platform: "INSTAGRAM",
        values: {
          shareToStory: false,
          shareToFeed: true,
          trialReels: true,
          graduationStrategy: "SS_PERFORMANCE",
        },
      },
      segments: [{ text: "Trailer", media: [attachment] }],
    },
    lines: [
      "Trial Reel · Automatic sharing based on performance",
      "Share Reel to feed · Yes",
    ],
    absent: "Instagram Story",
  },
  {
    name: "Facebook Page Story",
    publication: {
      connectionId: "connection_facebook",
      settings: {
        platform: "FACEBOOK",
        values: { shareToStory: true, privacy: "PUBLIC" },
      },
      segments: story,
    },
    lines: ["Facebook Page Story · Public"],
    absent: "Page link",
  },
  {
    name: "Facebook Page link",
    publication: {
      connectionId: "connection_facebook",
      settings: {
        platform: "FACEBOOK",
        values: {
          privacy: "PUBLIC",
          destinationLink: "https://example.com/launch",
        },
      },
      segments: [{ text: "Read more", media: [] }],
    },
    lines: [
      "Facebook Page post · Public",
      "Page link · https://example.com/launch",
    ],
    absent: "Page Story",
  },
  {
    name: "Threads reply controls, topic, preview and descriptions",
    publication: {
      connectionId: "connection_threads",
      settings: {
        platform: "THREADS",
        values: {
          replyControl: "mentioned",
          topicTag: "Studio news",
          previewLink: "https://example.com/film",
        },
      },
      segments: [
        { text: "Premiere", media: [] },
        {
          text: "Behind the scenes",
          media: [
            { id: "media_first1234567", altText: "Film crew" },
            { id: "media_other1234567", altText: "Outdoor stage" },
          ],
        },
      ],
    },
    lines: [
      "Who can reply · Mentioned only",
      "First post topic · Studio news",
      "First post preview · https://example.com/film",
      "Attachment 1 description · Film crew",
      "Attachment 2 description · Outdoor stage",
    ],
    absent: "Page link",
  },
];

for (const { name, publication, lines, absent } of cases) {
  test("approvers see the selected " + name, async ({ page }) => {
    await page.addInitScript((reviewPublication) => {
      window.fixtureConfig = {
        team: { role: "approver", publicShareLinks: false },
        revisionPost: "scheduled",
        pendingReview: true,
        reviewPublication,
      };
    }, publication);
    await page.goto("/posts?status=review");
    await page.getByRole("button", { name: "Approve", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Approve post" });
    for (const line of lines) {
      await expect(dialog.getByText(line, { exact: true })).toBeVisible();
    }
    await expect(dialog).not.toContainText(absent);
    await expect(dialog).not.toContainText("New draft caption");
  });
}
