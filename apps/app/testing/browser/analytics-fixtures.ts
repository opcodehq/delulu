import type {
  InsightTotals,
  LiveInsights,
} from "@delulu/core/domain/analytics";

export const reportPath =
  /^\/v1\/workspaces\/workspace_a\/analytics\/connections\/connection_(insta0000001|youtube|tiktok|googlebusiness|x|linkedin|bluesky|farcaster|pinterest|threads|facebook)\/insights$/;

const empty = {
  impressions: null,
  engagements: null,
  reach: null,
  profileViews: null,
  followersGained: null,
};
const reports: Record<
  string,
  { platform: string; timeZone: string; ranking: string; totals: InsightTotals }
> = {
  connection_insta0000001: {
    platform: "INSTAGRAM",
    timeZone: "UTC",
    ranking: "Lifetime interactions among the 50 most recent posts",
    totals: {
      impressions: 4,
      reach: 3,
      engagements: 2,
      profileViews: 0,
      followersGained: 0,
    },
  },
  connection_threads: {
    platform: "THREADS",
    timeZone: "America/Los_Angeles",
    ranking: "Lifetime interactions among the 10 most recent posts",
    totals: { ...empty, profileViews: 17, engagements: 2 },
  },
  connection_youtube: {
    platform: "YOUTUBE",
    timeZone: "America/Los_Angeles",
    ranking:
      "Interactions among the 50 most viewed videos in the selected period",
    totals: { ...empty, impressions: 12, engagements: 2, followersGained: 0 },
  },
  connection_googlebusiness: {
    platform: "GOOGLE_BUSINESS",
    timeZone: "UTC",
    ranking:
      "Post rankings are unavailable for Google Business Profile locations",
    totals: { ...empty, impressions: 452, engagements: 85 },
  },
  connection_tiktok: {
    platform: "TIKTOK",
    timeZone: "UTC",
    ranking:
      "Lifetime interactions on up to 100 public videos published during the period",
    totals: { ...empty, impressions: 452, engagements: 85 },
  },
  connection_x: {
    platform: "TWITTER",
    timeZone: "UTC",
    ranking:
      "Period engagements on up to 100 recent X posts, excluding reposts",
    totals: { ...empty, impressions: 183, engagements: 19 },
  },
  connection_farcaster: {
    platform: "FARCASTER",
    timeZone: "UTC",
    ranking:
      "Lifetime interactions on up to 25 recent casts delivered by this workspace per period",
    totals: { ...empty, engagements: 6 },
  },
  connection_bluesky: {
    platform: "BLUESKY",
    timeZone: "UTC",
    ranking:
      "Lifetime interactions on up to 25 recent workspace posts per period, using the first post of each thread",
    totals: { ...empty, engagements: 6 },
  },
  connection_linkedin: {
    platform: "LINKEDIN",
    timeZone: "UTC",
    ranking:
      "Lifetime interactions on the five most recent posts published through this workspace",
    totals: { ...empty, impressions: 34, engagements: 8 },
  },
  connection_pinterest: {
    platform: "PINTEREST",
    timeZone: "UTC",
    ranking: "Top 10 Pins by organic engagements in the selected period",
    totals: { ...empty, impressions: 26, engagements: 0 },
  },
  connection_facebook: {
    platform: "FACEBOOK",
    timeZone: "America/Los_Angeles",
    ranking: "Lifetime reactions among the 10 most recent published Page posts",
    totals: {
      ...empty,
      impressions: 37,
      engagements: 12,
      profileViews: 3,
      followersGained: 2,
    },
  },
};

export function analyticsFixture(
  id: string,
  now: string,
  windowDays: number
): LiveInsights {
  const { platform, timeZone, ranking, totals } = reports[id]!;
  const period = {
    since: "2026-10-02",
    until: "2026-10-03",
    totals,
    points: [
      {
        date: "2026-10-02",
        ...totals,
        engagements: platform === "THREADS" ? null : totals.engagements,
      },
    ],
  };
  const posts: Record<string, LiveInsights["topPosts"]> = {
    INSTAGRAM: [
      {
        id: "1789",
        caption: "Studio tour",
        mediaType: "VIDEO",
        publishedAt: now,
        permalink: null,
        impressions: 0,
        reach: null,
        engagements: 4,
        receipt: { postId: "post_fixture0001", targetId: "target_fixture0001" },
      },
      {
        id: "1790",
        caption: "Unlinked photo",
        mediaType: "IMAGE",
        publishedAt: now,
        permalink: null,
        impressions: 1,
        reach: 0,
        engagements: 0,
        receipt: null,
      },
    ],
    YOUTUBE: [
      {
        id: "report",
        caption: "A channel update",
        permalink: "https://www.youtube.com/watch?v=report",
        mediaType: "VIDEO",
        publishedAt: "2026-10-02T01:30:00Z",
        impressions: 12,
        reach: null,
        engagements: 2,
        receipt: null,
      },
    ],
    TIKTOK: [
      {
        id: "987",
        caption: "Video update",
        permalink: "https://www.tiktok.com/@example/video/987",
        mediaType: "VIDEO",
        publishedAt: now,
        impressions: 100,
        reach: null,
        engagements: 7,
        receipt: null,
      },
    ],
    TWITTER: [
      {
        id: "123",
        caption: "Team update",
        permalink: "https://x.com/i/status/123",
        mediaType: "POST",
        publishedAt: now,
        impressions: 40,
        reach: null,
        engagements: 9,
        receipt: null,
      },
    ],
    FARCASTER: [
      {
        id: "0x" + "a".repeat(40),
        caption: "Cast update",
        permalink: "https://farcaster.xyz/~/conversations/0x" + "a".repeat(40),
        mediaType: "CAST",
        publishedAt: now,
        impressions: null,
        reach: null,
        engagements: 6,
        receipt: { postId: "post_a", targetId: "target_a" },
      },
    ],
    BLUESKY: [
      {
        id: "at://did:plc:abcdefghijklmnopqrstuvwx/app.bsky.feed.post/first",
        caption: "Sky update",
        permalink:
          "https://bsky.app/profile/did:plc:abcdefghijklmnopqrstuvwx/post/first",
        mediaType: "POST",
        publishedAt: now,
        impressions: null,
        reach: null,
        engagements: 6,
        receipt: { postId: "post_a", targetId: "target_a" },
      },
    ],
    LINKEDIN: [
      {
        id: "urn:li:share:123",
        caption: null,
        permalink: "https://www.linkedin.com/feed/update/urn:li:share:123/",
        mediaType: "POST",
        publishedAt: now,
        impressions: 21,
        reach: null,
        engagements: 6,
        receipt: { postId: "post_a", targetId: "target_a" },
      },
    ],
    FACEBOOK: [
      {
        id: "103_456",
        caption: "Bakery launch",
        permalink: "https://www.facebook.com/103/posts/456",
        mediaType: "POST",
        publishedAt: now,
        impressions: 18,
        reach: 7,
        engagements: 5,
        receipt: null,
      },
    ],
  };
  return {
    reporting: {
      workspaceId: "workspace_a",
      connectionId: id,
      windowDays,
      platform,
      timeZone,
      interval: "day",
      unit: "count",
      endExclusive: true,
      maxWindowDays: 90,
      historyStart:
        platform === "PINTEREST" || platform === "INSTAGRAM"
          ? "2026-07-05"
          : null,
      freshSeconds: 3600,
      definitions:
        platform === "PINTEREST"
          ? {
              impressions: "Organic Pin impressions",
              engagements: "Organic Pin engagements",
              reach: "Unavailable",
            }
          : platform === "INSTAGRAM"
            ? {
                impressions: "Views",
                reach: "Unique accounts reached",
                engagements: "Total interactions",
                profileViews: "Profile views",
                followersGained: "Followers gained",
              }
            : {},
      ranking,
    },
    current: period,
    previous: {
      ...period,
      ...(platform === "PINTEREST"
        ? {
            totals: { ...empty },
            missing: {
              impressions: "incomplete_period" as const,
              engagements: "outside_history" as const,
            },
          }
        : platform === "INSTAGRAM"
          ? {
              totals: { ...totals, reach: null, profileViews: null },
              missing: {
                reach: "unique_reach_unavailable" as const,
                profileViews: "not_reported" as const,
              },
            }
          : {}),
      since: "2026-10-01",
      until: "2026-10-02",
      points: [],
    },
    percentageChange:
      platform === "PINTEREST"
        ? empty
        : { ...empty, impressions: 0, engagements: 0 },
    cachedAt: platform === "PINTEREST" ? "2026-10-02T08:00:00.000Z" : now,
    stale: platform === "PINTEREST",
    topPosts: posts[platform] ?? [],
  };
}
