import type { WorkspaceRole } from "@delulu/core";
import type { AgencyView } from "@delulu/core/domain/agency";
import type { BrandPresentation } from "@delulu/core/domain/brand";
import type { TwitterSettings } from "@delulu/core/publishing/post";
import type { PostView, TargetView } from "@/shared/workspace-views";
import {
  type AgencyCustomerFixtureConfig,
  agencyCustomerFixture,
} from "./agency-customer-fixtures";
import {
  type AgencyFundingFixtureConfig,
  agencyFundingFixture,
} from "./agency-funding-fixtures";
import { analyticsFixture, reportPath } from "./analytics-fixtures";
import {
  type ArticleFixtureConfig,
  createArticleFixtures,
} from "./article-fixtures";
import {
  type CancellationFixtureConfig,
  createCancellationFixtures,
} from "./cancellation-fixtures";
import {
  type ChannelMessageFixtureConfig,
  createChannelMessageFixtures,
} from "./channel-message-fixtures";
import { FIXTURE_NOW as now } from "./fixture-time";
import {
  createMediaUploadFixtures,
  type MediaUploadFixtureConfig,
} from "./media-upload-fixtures";

const listEndpoint =
  /^\/v1\/workspaces\/workspace_[ab]\/(posts|connections|media|tags|members|automations\/instagram\/dm)$/;
const list = (data: unknown[] = []) => ({
  data,
  total: data.length,
  offset: 0,
  limit: 100,
});
/** Workspace A becomes a team workspace when `team` is configured. */
const memberships = (
  team?: FixtureConfig["team"],
  brands?: FixtureConfig["workspaceBrands"]
) =>
  list(
    ["a", "b"].map((id) => ({
      workspaceId: `workspace_${id}`,
      name: `Workspace ${id.toUpperCase()}`,
      slug: null,
      isPersonal: !(team && id === "a"),
      role: team && id === "a" ? team.role : "owner",
      clerkOrgId: team && id === "a" ? "org_fixture" : null,
      agencyId:
        brands && Object.hasOwn(brands, `workspace_${id}`)
          ? `agency_${id}`
          : null,
    }))
  );
const workspaceDetailPath = /^\/v1\/workspaces\/(workspace_[ab])$/;
const fixtureConnections = [
  ["connection_x", "TWITTER", "swaraj"],
  ["connection_linkedin", "LINKEDIN", "Swaraj Bachu"],
  ["connection_insta0000001", "INSTAGRAM", "Swaraj"],
  ["connection_youtube", "YOUTUBE", "Swaraj Human"],
  ["connection_tiktok", "TIKTOK", "swaraj"],
].map(([id, platform, displayName]) => ({
  id,
  platform,
  profileId: `${id}_profile`,
  username: displayName.toLowerCase().replaceAll(" ", ""),
  displayName,
  profileImage: null,
  expiresAt: null,
}));
const samplePost = (workspaceId: string) => ({
  id: "post_fixture0001",
  workspaceId,
  status: "draft",
  source: "app",
  externalSubmissionId: null,
  createdAt: now,
  updatedAt: now,
  groups: [
    {
      id: "post_group_fixture01",
      isDefault: true,
      segments: [{ text: "Launch week starts Monday", media: [] }],
    },
  ],
  targets: [],
});
const skyRecord = {
  uri: "at://did:plc:u5cwb2mwiv2bfq53cjufe6yn/app.bsky.feed.post/test",
  cid: "bafyreig2fjxi3rptqdgylg7e5hmjl6mcke7rn2b6cugzlqq3i4zu6rq52q",
};
const revisionPost = (
  status: "scheduled" | "published",
  platform?: "PINTEREST" | "LINKEDIN" | "BLUESKY" | "SNAPCHAT"
) => {
  const groupId = "post_group_123456789012";
  const publication = window.fixtureConfig?.reviewPublication;
  const cast = window.fixtureConfig?.farcasterPost;
  const business = window.fixtureConfig?.businessReview;
  const baseTarget = {
    id: "post_target_123456789012",
    revisionId: "post_revision_000000000002",
    connectionId: business
      ? "connection_bakery"
      : platform === "BLUESKY"
        ? "connection_bluesky"
        : platform === "LINKEDIN"
          ? "connection_linkedin"
          : "connection_x",
    groupId,
    settings: business
      ? {
          platform: "GOOGLE_BUSINESS",
          values: {
            topicType: business,
            languageCode: "en-GB",
            eventTitle: "Open day",
            eventStart: "2027-05-01T10:00",
            eventEnd: "2027-05-01T16:00",
            callToActionType: "SIGN_UP",
            callToActionUrl: "https://bakery.example.test/rsvp",
            offerCouponCode: "BREAD",
            offerRedeemUrl: "https://bakery.example.test/redeem",
            offerTerms: "One per customer",
          },
        }
      : platform === "SNAPCHAT"
        ? { platform, values: { locale: "fr_CA" } }
        : platform === "BLUESKY"
          ? {
              platform,
              values: {
                card: {
                  uri: "https://example.test/story",
                  title: "Selected link card",
                },
                reference: { kind: "quote", post: skyRecord, root: skyRecord },
              },
            }
          : platform === "LINKEDIN"
            ? {
                platform,
                values: {
                  visibility:
                    window.fixtureConfig?.linkedinAudience ?? "CONNECTIONS",
                  ...(window.fixtureConfig?.linkedinMentions
                    ? {
                        mentions: [
                          { start: 0, name: "Jane", urn: "urn:li:person:ABC" },
                        ],
                      }
                    : {}),
                  ...(window.fixtureConfig?.linkedinReshare
                    ? { reshareOf: window.fixtureConfig.linkedinReshare }
                    : {}),
                  ...(window.fixtureConfig?.linkedinPoll
                    ? {
                        poll: {
                          question: "Which day?",
                          options: ["Monday", "Tuesday"],
                          duration: "THREE_DAYS",
                        },
                      }
                    : {}),
                  ...(window.fixtureConfig?.linkedinCard
                    ? {
                        card: {
                          uri: "https://example.test/story",
                          title: "Selected article",
                        },
                      }
                    : {}),
                  disableResharing:
                    window.fixtureConfig?.linkedinPost === "member",
                },
              }
            : platform === "PINTEREST"
              ? {
                  platform: "PINTEREST",
                  values: {
                    boardId: "222",
                    boardSectionId: "333",
                    destinationLink: "https://shop.example.test/vase",
                  },
                }
              : {
                  platform: "TWITTER",
                  values: { replyRestriction: "everyone" },
                },
    scheduledAt: window.fixtureConfig?.pendingReview
      ? window.fixtureConfig.reviewTiming === "immediate"
        ? null
        : window.fixtureConfig.reviewTiming === "missed"
          ? "2020-01-01T12:00:00.000Z"
          : "2099-01-01T12:00:00.000Z"
      : "2026-10-09T12:00:00.000Z",
    status: status === "published" ? "published" : "pending",
    attempts: status === "published" ? 1 : 0,
    platformPostId: status === "published" ? "remote_post_1" : null,
    platformPostUrl:
      status === "published" ? "https://example.com/post/1" : null,
    postedAt: status === "published" ? now : null,
    error: null,
  };
  const target = publication
    ? {
        ...baseTarget,
        settings: publication.settings,
        connectionId: publication.connectionId,
      }
    : baseTarget;
  return {
    ...samplePost("workspace_a"),
    status,
    draftVersion: 3,
    draftRevisionId: "post_revision_000000000003",
    selectedRevisionId: "post_revision_000000000002",
    hasUnselectedChanges: true,
    groups: [
      {
        id: groupId,
        isDefault: true,
        segments: [
          {
            text: window.fixtureConfig?.linkedinMentions
              ? "Jane and Jane at Acme"
              : "New draft caption",
            ...(publication?.settings.platform === "YOUTUBE" && {
              tags: ["new draft", "studio"],
            }),
            ...(platform === "LINKEDIN" &&
            !window.fixtureConfig?.linkedinCard &&
            !window.fixtureConfig?.linkedinPoll &&
            !window.fixtureConfig?.linkedinReshare
              ? {
                  title: "Quarterly results",
                  media: [
                    { id: "media_deck12345678", altText: "Report cover" },
                    ...(window.fixtureConfig?.linkedinMixedMedia
                      ? [{ id: "media_pin123456789" }]
                      : []),
                  ],
                }
              : platform === "PINTEREST"
                ? {
                    title: "Blue vase",
                    media: window.fixtureConfig?.pinterestVideo
                      ? [{ id: "media_pin123456789" }]
                      : [],
                  }
                : { media: [] }),
          },
        ],
      },
    ],
    selectedGroups: [
      ...(window.fixtureConfig?.reviewGroups === "multiple"
        ? [
            {
              id: "post_group_234567890123",
              isDefault: false,
              segments: [{ text: "Company announcement", media: [] }],
            },
            {
              id: "post_group_345678901234",
              isDefault: false,
              segments: [{ text: "Unused caption", media: [] }],
            },
          ]
        : []),
      {
        id: groupId,
        isDefault: true,
        segments: publication?.segments ?? [
          {
            text: window.fixtureConfig?.linkedinMentions
              ? "Jane at launch"
              : "Scheduled caption",
            media: [],
          },
        ],
      },
    ],
    targets: [
      window.fixtureConfig?.tiktokCreator
        ? {
            ...target,
            connectionId: "connection_tiktok",
            settings: {
              platform: "TIKTOK",
              values: {
                privacy: "MUTUAL_FOLLOW_FRIENDS",
                allowComments: true,
                allowDuet: false,
                allowStitch: true,
                isAigc: true,
                promotionContent: "BOTH",
              },
            },
          }
        : cast
          ? {
              ...target,
              connectionId: "connection_farcaster",
              settings: {
                platform: "FARCASTER",
                values: { channelId: "garden" },
              },
            }
          : window.fixtureConfig?.twitterReview
            ? {
                ...target,
                settings: {
                  platform: "TWITTER",
                  values: window.fixtureConfig.twitterReview,
                },
              }
            : target,
      ...(window.fixtureConfig?.reviewGroups
        ? [
            {
              ...target,
              id: "post_target_234567890123",
              connectionId: "connection_linkedin",
              groupId: "post_group_234567890123",
              settings: {
                platform: "LINKEDIN",
                values: { visibility: "PUBLIC" },
              },
            },
          ]
        : []),
    ],
    draftTargets: [
      window.fixtureConfig?.trialReelDraft
        ? {
            connectionId: "connection_insta0000001",
            groupId,
            scheduledAt: target.scheduledAt,
            settings: {
              platform: "INSTAGRAM",
              values: {
                shareToFeed: true,
                shareToStory: false,
                trialReels: true,
                graduationStrategy: "MANUAL",
              },
            },
          }
        : {
            connectionId: target.connectionId,
            groupId,
            settings:
              platform === "BLUESKY"
                ? { platform, values: {} }
                : target.settings,
            scheduledAt: target.scheduledAt,
          },
    ],
  };
};
const sharedPost = (access: "anyone" | "workspace") => ({
  workspaceName: "Northwind Studio",
  postId: "post_fixture0001",
  postStatus: "scheduled",
  updatedAt: now,
  access,
  expiresAt: "2026-10-09T12:00:00.000Z",
  channels: [
    {
      targetId: "post_target_x",
      platform: "TWITTER",
      displayName: "Northwind",
      username: "northwind",
      profileImage: null,
      scheduledAt: "2026-10-05T15:00:00.000Z",
      status: "pending",
      segments: [
        {
          text: "Launch week starts Monday. Here's what's coming 🧵",
          media: [],
        },
        { text: "Day one: the new composer.", media: [] },
      ],
    },
    {
      targetId: "post_target_li",
      platform: "LINKEDIN",
      displayName: "Northwind Studio",
      username: "northwind-studio",
      profileImage: null,
      scheduledAt: "2026-10-05T15:00:00.000Z",
      status: "pending",
      segments: [
        {
          text: "We're kicking off launch week on Monday with a redesigned composer.",
          media: [],
        },
      ],
    },
  ],
  comments: [
    {
      id: "share_comment_1",
      authorName: "Priya",
      body: "Love the thread opener.",
      createdAt: now,
    },
  ],
});
/** Effect's HttpClient sends JSON bodies as bytes; plain fetch sends strings. */
const jsonBody = (body: BodyInit | null | undefined) =>
  JSON.parse(
    typeof body === "string"
      ? body
      : body instanceof Uint8Array || body instanceof ArrayBuffer
        ? new TextDecoder().decode(body)
        : "{}"
  );
const errorBody = (code: string, message: string, details = {}) => ({
  error: { code, message, details },
});
const shareFailures: Record<string, { status: number; body: unknown }> = {
  expired: {
    status: 410,
    body: errorBody("ShareLinkExpiredError", "This share link has expired."),
  },
  missing: {
    status: 404,
    body: errorBody("NotFoundError", "Not found", { resource: "share_link" }),
  },
  outsider: {
    status: 403,
    body: errorBody("ForbiddenError", "Members only"),
  },
};
const automationPath =
  /^\/v1\/workspaces\/workspace_[ab]\/automations\/instagram\/dm(?:\/([^/]+))?$/;
const connectionMediaPath =
  /^\/v1\/workspaces\/workspace_[ab]\/connections\/([^/]+)\/media$/;
/** A saved comment-to-DM flow with a follower check and a quick reply. */
const sampleAutomation = (workspaceId: string, pendingTarget = false) => ({
  id: "automation_fixture",
  workspaceId,
  connectionId: "connection_insta0000001",
  platform: "instagram",
  category: "dm",
  name: "Guide giveaway",
  description: null,
  enabled: false,
  triggers: [
    {
      id: "trigger_fixture",
      type: "trigger",
      triggerType: "comment",
      targetMode: pendingTarget ? "specific" : "all",
      targetPostIds: [],
      pendingPostIds: pendingTarget ? ["post_pending00001"] : [],
      keywordFilter: { operator: "contains", value: "GUIDE" },
      nextStepId: "step_follow",
    },
  ],
  steps: [
    {
      id: "step_follow",
      type: "condition",
      operator: "is_follower",
      yesStepId: "step_link",
      noStepId: "step_ask",
    },
    {
      id: "step_link",
      type: "send_dm",
      messageTemplate: "Here is the guide you asked for!",
      buttons: [
        { type: "url", title: "Open guide", url: "https://example.com/guide" },
      ],
    },
    {
      id: "step_ask",
      type: "send_dm",
      messageTemplate: "Follow us first, then tap below to get the guide.",
      buttons: [
        {
          type: "quick_reply",
          title: "I followed",
          payload: "followed",
          nextStepId: "step_thanks",
        },
      ],
    },
    {
      id: "step_thanks",
      type: "send_dm",
      messageTemplate: "Thanks for the follow! Here is the guide.",
    },
  ],
  notes: [],
  nodePositions: {},
  totalTriggered: 0,
  totalDmsSent: 0,
  totalFailed: 0,
  createdAt: now,
  updatedAt: now,
});
const reviewBrandPath = /^\/v1\/public\/shares\/([^/]+)\/brand$/;
const shareViewPath = /^\/v1\/(public\/)?shares\/([^/]+)(\/comments)?$/;
const shareLinkPath =
  /^\/v1\/workspaces\/workspace_[ab]\/posts\/([^/]+)\/share$/;
const agencyBrandPath = /^\/v1\/agencies\/([^/]+)\/brand$/;
const workspaceBrandPath = /^\/v1\/workspaces\/(workspace_[ab])\/brand$/;
const publicBrandPath = /^\/v1\/brands\/([^/]+)$/;
export interface FixtureConfig
  extends AgencyCustomerFixtureConfig,
    AgencyFundingFixtureConfig,
    ArticleFixtureConfig,
    ChannelMessageFixtureConfig,
    MediaUploadFixtureConfig,
    CancellationFixtureConfig {
  pinterestVideo?: boolean;
  threadsPost?: boolean;
  farcasterPost?: boolean;
  blueskyPost?: boolean;
  facebookPage?: boolean;
  pinterestPost?: boolean;
  snapchatPost?: boolean;
  linkedinPost?: "member" | "organization";
  linkedinMixedMedia?: boolean;
  linkedinCard?: boolean;
  linkedinAudience?: "CONNECTIONS" | "LOGGED_IN";
  linkedinMentions?: boolean;
  reviewPublication?: Pick<TargetView, "settings" | "connectionId"> & {
    segments: PostView["groups"][number]["segments"];
  };
  twitterReview?: TwitterSettings;
  reviewGroups?: "multiple" | "missing";
  linkedinPoll?: boolean;
  linkedinReshare?: string;
  trialReelDraft?: boolean;
  revisionPost?: "scheduled" | "published";
  revisionWrites?: unknown[];
  pendingReview?: boolean;
  reviewTiming?: "missed" | "immediate";
  reviewSelectionChanged?: boolean | "workspace" | "post" | "unversioned";
  reviewWrites?: unknown[];
  holdPostList?: boolean;
  agencies?: AgencyView[];
  workspaceBrands?: Record<string, BrandPresentation | null>;
  publicBrands?: BrandPresentation[];
  destinationBrand?: {
    brand: BrandPresentation;
    brandReturn: string;
    completion?: string;
  };
  shareBrands?: Record<string, BrandPresentation | null>;
  /** Simulate another administrator committing before the first brand save. */
  agencyConflict?: boolean;
  agencyWrites?: { method: string; body: unknown }[];
  tiktokCreator?: "private" | "public";
  connections?: boolean;
  reportingAccounts?: boolean;
  mismatchedReport?: "workspaceId" | "connectionId" | "windowDays";
  pagedAccounts?: boolean;
  /** Make workspace A a team workspace with this role and sharing policy. */
  team?: {
    role: WorkspaceRole;
    publicShareLinks: boolean;
  };
  /** One draft in the posts list, for post menu flows. */
  samplePosts?: boolean;
  signedOut?: boolean;
  /** Clerk's `setActive` never completes, as if the org switch is pending. */
  holdOrgSwitch?: boolean;
  /** A teammate already shared the post with anyone; creating conflicts. */
  shareConflict?: boolean;
  reviewUrl?: string;
  reviewMemberToken?: string;
  businessReview?: "EVENT" | "OFFER" | "STANDARD";
  googleBusinessTargets?: {
    id: string;
    title: string;
    address?: string;
    eligible: boolean;
  }[];
  linkedInTargets?: {
    id: string;
    name: string;
    type: "member" | "organization";
  }[];
  dashboardWarnings?: boolean;
  latency?: number;
  failures?: Record<string, number>;
  workspaceLatency?: Record<string, number>;
  holdAgencyCheckout?: boolean;
  holdBrandWorkspaceId?: string;
  totalPosts?: Record<string, number>;
  /** Writes made through the automation editor, newest last. */
  automationWrites?: { method: string; body: unknown }[];
  /** An existing automation waiting for its scheduled Instagram post. */
  automationPendingPost?: boolean;
}
declare global {
  interface Window {
    fixtureConfig?: FixtureConfig;
    releaseFixturePostList?: () => void;
  }
}
export const unhandled: string[] = [];
export const requests: { url: string; start: number; end?: number }[] = [];
export let pending = 0;
let shareLink: Record<string, unknown> | null = null;
export function installFixtures() {
  window.fixtureConfig ??= {
    dashboardWarnings: new URLSearchParams(location.search).has("warnings"),
    connections: new URLSearchParams(location.search).has("accounts"),
    threadsPost: new URLSearchParams(location.search).has("threads"),
    farcasterPost: new URLSearchParams(location.search).has("farcaster"),
    blueskyPost: new URLSearchParams(location.search).has("bluesky"),
    facebookPage: new URLSearchParams(location.search).has("facebook"),
    signedOut: new URLSearchParams(location.search).has("signed-out"),
  };
  const config = window.fixtureConfig;
  const articleFixture = createArticleFixtures(config);
  const channelMessageFixture = createChannelMessageFixtures(config);
  const mediaUploadFixture = createMediaUploadFixtures(config);
  const cancellationFixture = createCancellationFixtures(config);
  const agencies = config.agencies ?? [];
  const creationKeys = new Map<string, AgencyView>();
  let selectedPost = config.revisionPost
    ? revisionPost(
        config.revisionPost,
        config.snapchatPost
          ? "SNAPCHAT"
          : config.blueskyPost
            ? "BLUESKY"
            : config.pinterestPost
              ? "PINTEREST"
              : config.linkedinPost
                ? "LINKEDIN"
                : undefined
      )
    : null;
  let selectedReview = {
    id: "post_review_123456789012",
    postId: "post_fixture0001",
    revisionId:
      config.reviewSelectionChanged === "unversioned"
        ? null
        : "post_revision_000000000002",
    status: "pending",
    contentFingerprint: "fixture-fingerprint",
    submittedByMemberId: "member_123456789012",
    resolvedByMemberId: null as string | null,
    resolvedAt: null as string | null,
  };
  const savedAutomations = new Map<string, Record<string, unknown>>();
  Object.assign(window, { fixtureUnhandled: unhandled });
  const realFetch = window.fetch.bind(window);
  const fixtureFetch = async (
    input: Parameters<typeof window.fetch>[0],
    init?: Parameters<typeof window.fetch>[1]
  ) => {
    const url = new URL(
      input instanceof Request ? input.url : String(input),
      location.origin
    );
    if (url.hostname !== "fixture.local") {
      return realFetch(input, init);
    }
    const workspaceId = url.pathname.split("/")[3];
    const method =
      init?.method ?? (input instanceof Request ? input.method : "GET");
    const entry = {
      url: url.pathname + url.search,
      start: performance.now(),
      end: undefined as number | undefined,
    };
    requests.push(entry);
    pending++;
    if (
      config.holdBrandWorkspaceId === workspaceId &&
      workspaceBrandPath.test(url.pathname)
    ) {
      await new Promise<void>((resolve) =>
        window.addEventListener("fixture:release-brand", () => resolve(), {
          once: true,
        })
      );
    }
    if (
      config.holdAgencyCheckout &&
      url.pathname.startsWith("/v1/agency-billing/") &&
      url.pathname.endsWith("/checkout")
    ) {
      await new Promise<void>((resolve) =>
        window.addEventListener("fixture:release-checkout", () => resolve(), {
          once: true,
        })
      );
    }
    await new Promise((resolve) =>
      setTimeout(
        resolve,
        config.workspaceLatency?.[workspaceId] ?? config.latency ?? 150
      )
    );
    const failure = Object.entries(config.failures ?? {}).find(
      ([path, count]) => url.pathname.endsWith(path) && count > 0
    );
    if (failure && config.failures) {
      config.failures[failure[0]]--;
      entry.end = performance.now();
      pending--;
      return Response.json(
        { message: "Fixture service unavailable" },
        { status: 503 }
      );
    }
    let body: unknown;
    let status = 200;
    if (
      config.holdPostList &&
      method === "GET" &&
      url.pathname === "/v1/workspaces/workspace_a/posts"
    ) {
      await new Promise<void>((resolve) => {
        window.releaseFixturePostList = () => {
          config.holdPostList = false;
          window.releaseFixturePostList = undefined;
          resolve();
        };
      });
    }
    const reviewBrand = reviewBrandPath.exec(url.pathname);
    const shareView = shareViewPath.exec(url.pathname);
    const automation = automationPath.exec(url.pathname);
    const shareManage = shareLinkPath.exec(url.pathname);
    const agencyBrand = agencyBrandPath.exec(url.pathname);
    const workspaceBrand = workspaceBrandPath.exec(url.pathname);
    const publicBrand = publicBrandPath.exec(url.pathname);
    const agencyCustomer = agencyCustomerFixture(
      config,
      url.pathname,
      method,
      jsonBody(init?.body)
    );
    if (
      config.holdArticleList &&
      method === "GET" &&
      url.pathname.endsWith("/articles")
    ) {
      await new Promise<void>((resolve) =>
        window.addEventListener(
          "fixture:release-article-list",
          () => resolve(),
          { once: true }
        )
      );
    }
    const articleResponse = articleFixture(
      url.pathname,
      method,
      jsonBody(init?.body),
      url.searchParams
    );
    if (
      config.holdChannelList &&
      method === "GET" &&
      url.pathname.endsWith("/channel-messages")
    ) {
      await new Promise<void>((resolve) =>
        window.addEventListener(
          "fixture:release-channel-list",
          () => resolve(),
          { once: true }
        )
      );
    }
    const channelMessageResponse = channelMessageFixture(
      url.pathname,
      method,
      jsonBody(init?.body),
      url.searchParams.get("cursor")
    );
    const agencyFunding = agencyFundingFixture(
      config,
      url.pathname,
      method,
      jsonBody(init?.body)
    );
    const cancellationResponse = cancellationFixture(
      url.pathname,
      method,
      jsonBody(init?.body)
    );
    const mediaUploadResponse = mediaUploadFixture(
      url.pathname,
      method,
      init,
      jsonBody(init?.body)
    );
    if (cancellationResponse) {
      body = cancellationResponse.body;
      status = cancellationResponse.status;
    } else if (agencyFunding) {
      body = agencyFunding.body;
      status = agencyFunding.status;
      if (status === 501) {
        unhandled.push(`${method} ${url.pathname}`);
      }
    } else if (
      method === "GET" &&
      ((config.linkedinPost &&
        url.pathname ===
          "/v1/workspaces/workspace_a/media/media_deck12345678") ||
        ((config.pinterestVideo || config.linkedinMixedMedia) &&
          url.pathname ===
            "/v1/workspaces/workspace_a/media/media_pin123456789"))
    ) {
      const video = url.pathname.endsWith("/media_pin123456789");
      body = {
        ...(video
          ? {
              id: "media_pin123456789",
              bucketKey: "sealed/market.mp4",
              url: "/market.mp4",
              mediaType: "video",
              mimeType: "video/mp4",
            }
          : {
              id: "media_deck12345678",
              bucketKey: "sealed/report.pdf",
              url: "/report.pdf",
              mediaType: "document",
              mimeType: "application/pdf",
            }),
        sizeBytes: "2048",
        width: null,
        height: null,
        durationSeconds: null,
        thumbnails: [],
        altText: null,
        status: "ready",
        createdAt: now,
      };
    } else if (mediaUploadResponse) {
      body = mediaUploadResponse.body;
      status = mediaUploadResponse.status;
    } else if (channelMessageResponse) {
      body = channelMessageResponse.body;
      status = channelMessageResponse.status;
    } else if (articleResponse) {
      body = articleResponse.body;
      status = articleResponse.status;
    } else if (agencyCustomer) {
      body = agencyCustomer.body;
      status = agencyCustomer.status;
      if (status === 501) {
        unhandled.push(`${method} ${url.pathname}`);
      }
    } else if (workspaceBrand && method === "GET") {
      body = config.workspaceBrands?.[workspaceBrand[1]!] ?? null;
    } else if (publicBrand && method === "GET") {
      body = config.publicBrands?.find(
        (item) => item.publicSlug === publicBrand[1]
      );
      if (!body) {
        status = 404;
        body = errorBody("NotFoundError", "Brand page not found", {
          resource: "brand",
        });
      }
    } else if (
      config.team?.role === "approver" &&
      method === "GET" &&
      url.pathname === "/v1/workspaces/workspace_a/connections"
    ) {
      status = 403;
      body = errorBody(
        "ForbiddenError",
        "Approvers cannot access connection administration"
      );
    } else if (
      config.team &&
      method === "GET" &&
      url.pathname === "/v1/workspaces/workspace_a/reviews"
    ) {
      body = config.pendingReview ? list([selectedReview]) : list();
    } else if (
      config.pendingReview &&
      method === "POST" &&
      url.pathname ===
        "/v1/workspaces/workspace_a/reviews/posts/post_fixture0001"
    ) {
      const payload = jsonBody(init?.body);
      config.reviewWrites ??= [];
      config.reviewWrites.push(payload);
      selectedReview = {
        ...selectedReview,
        status: payload.action === "approve" ? "approved" : "rejected",
        resolvedByMemberId: "member_reviewer0001",
        resolvedAt: now,
      };
      body = selectedReview;
    } else if (
      selectedPost &&
      method === "GET" &&
      url.pathname ===
        "/v1/workspaces/workspace_a/reviews/posts/post_fixture0001"
    ) {
      body = config.pendingReview ? selectedReview : null;
    } else if (
      selectedPost &&
      method === "GET" &&
      (url.pathname ===
        "/v1/workspaces/workspace_a/reviews/posts/post_fixture0001/activity" ||
        url.pathname ===
          "/v1/workspaces/workspace_a/posts/post_fixture0001/share/comments")
    ) {
      body = [];
    } else if (
      selectedPost &&
      url.pathname === "/v1/workspaces/workspace_a/posts/post_fixture0001" &&
      (method === "GET" || method === "PATCH")
    ) {
      if (method === "PATCH") {
        const payload = jsonBody(init?.body);
        config.revisionWrites ??= [];
        config.revisionWrites.push(payload);
        if (payload.expectedDraftVersion !== selectedPost.draftVersion) {
          status = 409;
          body = errorBody(
            "ConflictError",
            "The draft changed. Reload it before saving again.",
            { resource: "post" }
          );
        } else {
          selectedPost = {
            ...selectedPost,
            groups: payload.groups,
            draftTargets: payload.targets,
            draftVersion: selectedPost.draftVersion + 1,
          };
          body = selectedPost;
        }
      } else {
        body =
          config.reviewSelectionChanged === "workspace"
            ? { ...selectedPost, workspaceId: "workspace_b" }
            : config.reviewSelectionChanged === "post"
              ? { ...selectedPost, id: "post_other000001" }
              : config.reviewSelectionChanged === true
                ? {
                    ...selectedPost,
                    selectedRevisionId: "post_revision_000000000004",
                  }
                : selectedPost;
      }
    } else if (
      selectedPost &&
      url.pathname === "/v1/workspaces/workspace_a/posts" &&
      method === "GET"
    ) {
      body = list([selectedPost]);
    } else if (
      (url.pathname === "/v1/agencies" || url.pathname === "/v1/agencies/") &&
      method === "GET"
    ) {
      body = { data: agencies };
    } else if (
      (url.pathname === "/v1/agencies" || url.pathname === "/v1/agencies/") &&
      method === "POST"
    ) {
      const payload = jsonBody(init?.body);
      config.agencyWrites ??= [];
      config.agencyWrites.push({ method, body: payload });
      const existing = creationKeys.get(payload.idempotencyKey);
      if (existing) {
        body = existing;
      } else {
        const id = `agency_fixture${agencies.length + 1}`;
        const created: AgencyView = {
          id,
          name: payload.name,
          role: "owner",
          brand: {
            id: `brand_fixture${agencies.length + 1}`,
            agencyId: id,
            displayName: payload.name,
            accentColor: "#4f46e5",
            revision: 1,
            updatedAt: now,
            publicSlug: `brand-${String(agencies.length + 1).padStart(24, "0")}`,
            published: false,
            logoUrl: null,
            darkLogoUrl: null,
            supportUrl: null,
            privacyUrl: null,
            termsUrl: null,
            supportEmail: null,
          },
        };
        agencies.push(created);
        creationKeys.set(payload.idempotencyKey, created);
        body = created;
      }
    } else if (agencyBrand && (method === "GET" || method === "PATCH")) {
      const agency = agencies.find((item) => item.id === agencyBrand[1]);
      if (!agency) {
        status = 404;
        body = errorBody("NotFoundError", "Brand not found", {
          resource: "brand",
        });
      } else if (method === "GET") {
        body = agency.brand;
      } else {
        const payload = jsonBody(init?.body);
        config.agencyWrites ??= [];
        config.agencyWrites.push({ method, body: payload });
        if (agency.role === "member") {
          status = 403;
          body = errorBody(
            "ForbiddenError",
            "You do not have permission to manage this agency"
          );
        } else {
          let currentBrand = agency.brand;
          if (config.agencyConflict) {
            config.agencyConflict = false;
            currentBrand = {
              ...currentBrand,
              displayName: "Another administrator's brand",
              revision: currentBrand.revision + 1,
            };
          }
          if (payload.expectedRevision !== currentBrand.revision) {
            status = 409;
            body = errorBody(
              "ConflictError",
              "Brand settings changed. Reload the latest settings before saving again.",
              { resource: "brand" }
            );
          } else {
            currentBrand = {
              ...currentBrand,
              displayName: payload.displayName,
              accentColor: payload.accentColor,
              published: payload.published ?? currentBrand.published,
              logoUrl: payload.logoUrl ?? null,
              darkLogoUrl: payload.darkLogoUrl ?? null,
              supportUrl: payload.supportUrl ?? null,
              privacyUrl: payload.privacyUrl ?? null,
              termsUrl: payload.termsUrl ?? null,
              supportEmail: payload.supportEmail ?? null,
              revision: currentBrand.revision + 1,
            };
            body = currentBrand;
          }
          agencies[agencies.indexOf(agency)] = {
            ...agency,
            brand: currentBrand,
          };
        }
      }
    } else if (
      reviewBrand &&
      method === "GET" &&
      reviewBrand[1] === config.reviewMemberToken
    ) {
      body = config.shareBrands?.[reviewBrand[1]!];
      if (!body) {
        status = 404;
        body = errorBody("NotFoundError", "Link not found", {
          resource: "share_link",
        });
      }
    } else if (shareView) {
      const [, isPublic, token, comments] = shareView;
      const failure = shareFailures[token];
      if (failure) {
        status = failure.status;
        body = failure.body;
      } else if (
        (token === "members" || token === config.reviewMemberToken) &&
        isPublic
      ) {
        status = 401;
        body = errorBody("UnauthorizedError", "Sign in to view");
      } else if (token === "busy" && comments && method === "POST") {
        status = 429;
        body = errorBody("RateLimitedError", "Rate limit exceeded", {
          retryAfter: 60,
        });
      } else if (comments && method === "POST") {
        const payload = jsonBody(init?.body);
        body = {
          id: `share_comment_${requests.length}`,
          authorName: payload.authorName ?? "Fixture User",
          body: payload.body,
          createdAt: now,
        };
      } else if (!comments && method === "GET") {
        body = {
          ...sharedPost(
            token === "members" || token === config.reviewMemberToken
              ? "workspace"
              : "anyone"
          ),
          brand: config.shareBrands?.[token] ?? null,
        };
      } else {
        unhandled.push(`${method} ${url.pathname}`);
        status = 501;
        body = { message: `Missing fixture: ${method} ${url.pathname}` };
      }
    } else if (shareManage) {
      if (method === "POST" && config.shareConflict) {
        shareLink = {
          id: "share_link_teammate",
          postId: shareManage[1],
          token: "teammate-share-token",
          access: "anyone",
          expiresAt: "2026-10-09T12:00:00.000Z",
          expired: false,
          createdAt: now,
        };
        status = 409;
        body = errorBody(
          "ConflictError",
          "This post already has a share link.",
          {
            resource: "share_link",
          }
        );
      } else if (method === "POST" || method === "PATCH") {
        const payload = jsonBody(init?.body);
        shareLink = {
          id: "share_link_fixture",
          postId: shareManage[1],
          token: "fixture-share-token",
          ...(config.reviewUrl ? { reviewUrl: config.reviewUrl } : {}),
          access: payload.access ?? shareLink?.access ?? "anyone",
          expiresAt: "2026-10-09T12:00:00.000Z",
          expired: false,
          createdAt: now,
        };
        body = shareLink;
      } else if (method === "DELETE") {
        shareLink = null;
        body = { revoked: true };
      } else {
        body = shareLink;
      }
    } else if (
      automation &&
      (method === "POST" || (method === "PATCH" && automation[1])) &&
      automation[1] !== "runs" &&
      automation[1] !== "inbox"
    ) {
      const payload = jsonBody(init?.body);
      config.automationWrites = [
        ...(config.automationWrites ?? []),
        { method, body: payload },
      ];
      body = {
        ...sampleAutomation(workspaceId, config.automationPendingPost),
        ...savedAutomations.get(workspaceId),
        ...payload,
      };
      savedAutomations.set(workspaceId, body as Record<string, unknown>);
    } else if (automation?.[1] === "automation_fixture" && method === "GET") {
      body =
        savedAutomations.get(workspaceId) ??
        sampleAutomation(workspaceId, config.automationPendingPost);
    } else if (workspaceDetailPath.test(url.pathname)) {
      const id = workspaceDetailPath.exec(url.pathname)?.[1] ?? "";
      const team = id === "workspace_a" ? config.team : undefined;
      if (method === "PATCH" && team) {
        team.publicShareLinks = jsonBody(init?.body).publicShareLinks;
      }
      body = {
        id,
        name: `Workspace ${id.slice(-1).toUpperCase()}`,
        slug: null,
        isPersonal: !team,
        billingOwnerUserId: "fixture-user",
        publicShareLinks: team?.publicShareLinks ?? true,
      };
    } else if (
      config.automationPendingPost &&
      method === "GET" &&
      url.pathname.endsWith("/posts") &&
      url.searchParams.get("status") === "scheduled"
    ) {
      body = list([
        {
          ...samplePost(workspaceId),
          id: "post_pending00001",
          status: "scheduled",
          targets: [
            {
              id: "post_target_pending00001",
              connectionId: "connection_insta0000001",
              groupId: "post_group_fixture01",
              settings: {
                platform: "INSTAGRAM",
                values: {
                  shareToFeed: true,
                  shareToStory: false,
                  trialReels: true,
                  graduationStrategy: "MANUAL",
                },
              },
              scheduledAt: "2026-10-09T12:00:00.000Z",
              status: "pending",
              platformPostId: null,
              platformPostUrl: null,
              postedAt: null,
              error: null,
              attempts: 0,
            },
          ],
        },
      ]);
    } else if (
      config.samplePosts &&
      method === "GET" &&
      url.pathname.endsWith("/posts") &&
      (url.searchParams.get("status") ?? "draft").split(",").includes("draft")
    ) {
      body = list([samplePost(workspaceId)]);
    } else if (
      method === "POST" &&
      config.connections &&
      url.pathname.toLowerCase().endsWith("/connections/connect/instagram")
    ) {
      const choice = jsonBody(init?.body);
      body = {
        url: `${location.origin}/socials?accounts#${choice.includeAutomations ? "automation" : "publishing"}`,
        expiresIn: 600,
      };
    } else if (
      method === "POST" &&
      url.pathname === "/v1/workspaces/workspace_a/connections/farcaster"
    ) {
      const payload = jsonBody(init?.body);
      if (
        payload.apiKey === "fixture-key" &&
        payload.signerUuid === "19d0c5fd-9b33-4a48-a0e2-bc7b0555baec"
      ) {
        sessionStorage.setItem("fixtureFarcaster", "42");
        body = { fid: "42" };
      } else {
        status = 409;
        body = errorBody("ConflictError", "An approved signer is required", {
          resource: "connection",
        });
      }
      912;
    } else if (
      url.pathname === "/v1/connections/facebook-page/targets" &&
      method === "GET"
    ) {
      body = {
        brand: config.destinationBrand?.brand,
        brandReturn: config.destinationBrand?.brandReturn,
        targets: [
          { id: "101", name: "Read only", canPublish: false, canAnalyze: true },
          { id: "102", name: "Cafe", canPublish: true, canAnalyze: false },
          { id: "103", name: "Bakery", canPublish: true, canAnalyze: true },
        ],
      };
    } else if (
      url.pathname === "/v1/connections/facebook-page/complete" &&
      method === "POST"
    ) {
      const payload = jsonBody(init?.body);
      if (
        payload.selectionId === "test" &&
        payload.state === "signed" &&
        payload.targetId === "103" &&
        Object.keys(payload).length === 3
      ) {
        body = {
          status: "created",
          name: "Bakery",
          profileId: "103",
          ...(config.destinationBrand
            ? {
                brandReturn:
                  config.destinationBrand.completion ??
                  config.destinationBrand.brandReturn,
              }
            : { returnTarget: "onboarding-connect" }),
        };
      } else {
        status = 400;
        body = { error: { message: "Invalid Facebook destination" } };
      }
    } else if (method !== "GET") {
      unhandled.push(`${method} ${url.pathname}`);
      status = 501;
      body = { message: `Missing fixture: ${method} ${url.pathname}` };
    } else if (
      url.pathname === "/v1/connections/google-business/targets" &&
      method === "GET"
    ) {
      body = {
        brand: config.destinationBrand?.brand,
        brandReturn: config.destinationBrand?.brandReturn,
        targets: config.googleBusinessTargets ?? [
          {
            id: "locations/verified",
            title: "Main Bakery",
            address: "1 Main St",
            eligible: true,
          },
          { id: "locations/pending", title: "Pending Cafe", eligible: false },
        ],
      };
    } else if (url.pathname === "/v1/connections/linkedin/targets") {
      body = {
        brand: config.destinationBrand?.brand,
        brandReturn: config.destinationBrand?.brandReturn,
        targets: config.linkedInTargets ?? [
          { id: "member", name: "Alex Morgan", type: "member" },
          {
            id: "organization",
            name: "A company with a long name that must fit a compact destination choice",
            type: "organization",
          },
        ],
      };
    } else if (url.pathname === "/v1/me/workspaces") {
      body = memberships(config.team, config.workspaceBrands);
    } else if (url.pathname === "/v1/me/email-preferences") {
      body = { productLifecycleEnabled: true, marketingEnabled: false };
    } else if (
      config.connections &&
      method === "GET" &&
      reportPath.test(url.pathname)
    ) {
      const report = analyticsFixture(
        url.pathname.split("/").at(-2)!,
        now,
        Number(url.searchParams.get("windowDays") ?? 30)
      );
      const mismatch =
        report.reporting.platform === "LINKEDIN"
          ? config.mismatchedReport
          : undefined;
      body = mismatch
        ? {
            ...report,
            reporting: {
              ...report.reporting,
              [mismatch]: mismatch === "windowDays" ? 7 : "another",
            },
          }
        : report;
    } else if (url.pathname.endsWith("/analytics/operational")) {
      body = {
        workspaceId: url.pathname.split("/")[3],
        statsVersion: 1,
        counts: {
          totalPosts: config.totalPosts?.[workspaceId] ?? 0,
          drafts: 0,
          pendingReview: 0,
          scheduled: 0,
          publishing: 0,
          published: 0,
          partiallyFailed: 0,
          failed: 0,
          scheduledNextSevenDays: 0,
          publishedLastThirtyDays: 0,
        },
        streak: { currentDays: 0, longestDays: 0, lastPublishedDate: null },
        generatedAt: now,
      };
    } else if (url.pathname.endsWith("/billing/subscription")) {
      body = null;
    } else if (url.pathname.endsWith("/billing/usage")) {
      body = {
        billingOwnerUserId: "fixture-user",
        usage: {
          socialAccounts: 0,
          monthlyPosts: 0,
          mediaStorageBytes: 0,
          apiRequestsPerMonth: 0,
          dmsSent: 0,
          dmsSkipped: 0,
          transcriptionsUsed: 0,
        },
      };
    } else if (
      config.dashboardWarnings &&
      url.pathname.endsWith("/posts") &&
      url.searchParams.get("status") === "failed,partially_failed"
    ) {
      body = list([
        {
          id: "post_failed",
          workspaceId,
          status: "failed",
          source: "app",
          externalSubmissionId: null,
          createdAt: now,
          updatedAt: now,
          groups: [
            {
              id: "group_default",
              isDefault: true,
              segments: [
                {
                  text: "Our next product update is ready to share",
                  media: [],
                },
              ],
            },
          ],
          targets: [
            {
              id: "target_failed",
              connectionId: "connection_insta0000001",
              groupId: "group_default",
              settings: {
                platform: "THREADS",
                values: { replyControl: "everyone" },
              },
              scheduledAt: null,
              status: "failed",
              platformPostId: null,
              platformPostUrl: null,
              postedAt: null,
              error: "Connection expired. Reconnect your account and retry.",
              attempts: 1,
            },
          ],
        },
      ]);
    } else if (connectionMediaPath.test(url.pathname)) {
      body = {
        data:
          url.searchParams.get("kind") === "stories"
            ? []
            : [
                {
                  id: "media_reel",
                  caption: "Three hooks that doubled our saves",
                  mediaType: "VIDEO",
                  timestamp: now,
                  permalink: null,
                  thumbnailUrl: null,
                  mediaUrl: null,
                },
              ],
        nextCursor: null,
      };
    } else if (config.businessReview && url.pathname.endsWith("/connections")) {
      body = list([
        {
          ...fixtureConnections[0],
          id: "connection_bakery",
          platform: "GOOGLE_BUSINESS",
          displayName: "Main Bakery",
          profileId: "locations/123",
        },
      ]);
    } else if (config.pagedAccounts && url.pathname.endsWith("/connections")) {
      const offset = Number(url.searchParams.get("offset") ?? 0);
      if (
        ![0, 100].includes(offset) ||
        url.searchParams.get("limit") !== "100"
      ) {
        throw new Error("Unexpected account page");
      }
      const data =
        offset === 0
          ? Array.from({ length: 100 }, (_, index) => ({
              ...fixtureConnections[0],
              id: index ? "connection_x_" + index : "connection_x",
              profileId: "profile_" + index,
              displayName: "X profile " + index,
              username: "account" + index,
            }))
          : [fixtureConnections[2], fixtureConnections[3]];
      body = { ...list(data), offset, total: 102 };
    } else if (
      sessionStorage.getItem("fixtureFarcaster") === "42" &&
      url.pathname.endsWith("/connections")
    ) {
      body = list([
        ...fixtureConnections,
        {
          ...fixtureConnections[0],
          platform: "FARCASTER",
          id: "connection_farcaster",
          profileId: "42",
          displayName: "Farcaster #42",
          username: null,
        },
      ]);
    } else if (
      config.reportingAccounts &&
      url.pathname.endsWith("/connections")
    ) {
      body = list([
        ...fixtureConnections,
        {
          ...fixtureConnections[0],
          platform: "GOOGLE_BUSINESS",
          id: "connection_googlebusiness",
          profileId: "locations/123",
          username: "bakery",
        },
        {
          ...fixtureConnections[0],
          platform: "THREADS",
          id: "connection_threads",
          profileId: "4321",
        },
        {
          ...fixtureConnections[0],
          platform: "PINTEREST",
          id: "connection_pinterest",
          profileId: "creator",
        },
        {
          ...fixtureConnections[0],
          platform: "FACEBOOK",
          id: "connection_facebook",
          profileId: "103",
          username: "bakery",
        },
      ]);
    } else if (
      config.blueskyPost &&
      url.pathname ===
        "/v1/workspaces/workspace_a/connections/connection_bluesky/bluesky-post"
    ) {
      const link = url.searchParams.get("link");
      if (link === "https://bsky.app/profile/author.example/post/test") {
        const post = skyRecord;
        body = {
          handle: "author.example",
          text: "Summer in the mountains",
          post,
          root: post,
        };
      } else if (
        link === "https://bsky.app/profile/author.example/post/missing"
      ) {
        status = 503;
        body = { message: "Unavailable" };
      } else {
        throw new Error("Unexpected Bluesky reference");
      }
    } else if (
      config.pinterestPost &&
      url.pathname ===
        "/v1/workspaces/workspace_a/connections/connection_x/pinterest-destinations"
    ) {
      const board = url.searchParams.get("boardId");
      const bookmark = url.searchParams.get("bookmark");
      if (!(board || bookmark)) {
        body = { items: [{ id: "222", name: "Home" }], bookmark: "a+/=" };
      } else if (!board && bookmark === "a+/=") {
        body = { items: [{ id: "999", name: "Travel" }], bookmark: null };
      } else if (board === "999" && !bookmark) {
        body = { items: [{ id: "888", name: "Markets" }], bookmark: null };
      } else if (board === "222" && !bookmark) {
        body = { items: [], bookmark: null };
      } else if (board === "777" && !bookmark) {
        status = 503;
        body = { message: "Unavailable" };
      } else {
        throw new Error("Unexpected Pinterest destination query");
      }
    } else if (
      config.connections &&
      url.pathname ===
        "/v1/workspaces/workspace_a/connections/connection_youtube/youtube-categories"
    ) {
      const region = url.searchParams.get("regionCode");
      if (region === "US") {
        body = [
          { id: "27", title: "Education" },
          { id: "10", title: "Music" },
        ];
      } else if (region === "IN") {
        body = [];
      } else if (region === "ZZ") {
        status = 503;
        body = { message: "Unavailable" };
      } else {
        throw new Error("Unexpected YouTube category country");
      }
    } else if (
      config.tiktokCreator &&
      url.pathname ===
        "/v1/workspaces/workspace_a/connections/connection_tiktok/tiktok-creator-info"
    ) {
      body = {
        creator_username: "film",
        creator_nickname: "Studio Films",
        privacy_level_options:
          config.tiktokCreator === "public"
            ? ["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS"]
            : ["SELF_ONLY", "MUTUAL_FOLLOW_FRIENDS"],
        comment_disabled: false,
        duet_disabled: true,
        stitch_disabled: false,
        max_video_post_duration_sec: 60,
      };
    } else if (
      config.tiktokCreator &&
      url.pathname === "/v1/workspaces/workspace_a/connections"
    ) {
      body = list(
        fixtureConnections
          .filter((c) => c.platform === "TIKTOK")
          .map((c) => ({ ...c, displayName: "Studio Films" }))
      );
    } else if (
      config.farcasterPost &&
      url.pathname === "/v1/workspaces/workspace_a/connections"
    ) {
      body = list([
        ...fixtureConnections,
        {
          ...fixtureConnections[0],
          id: "connection_farcaster",
          platform: "FARCASTER",
          profileId: "42",
          displayName: "Example Cast",
          username: "garden",
        },
      ]);
    } else if (config.connections && url.pathname.endsWith("/connections")) {
      body = list(
        config.threadsPost
          ? [
              ...fixtureConnections,
              {
                ...fixtureConnections[0],
                id: "connection_threads",
                profileId: "4321",
                platform: "THREADS",
                displayName: "Example Threads",
                username: "examplethreads",
              },
            ]
          : config.blueskyPost
            ? [
                ...fixtureConnections,
                {
                  ...fixtureConnections[0],
                  id: "connection_bluesky",
                  profileId: "did:plc:abcdefghijklmnopqrstuvwx",
                  platform: "BLUESKY",
                  displayName: "Example Sky",
                  username: "example.bsky.social",
                },
              ]
            : config.facebookPage
              ? [
                  ...fixtureConnections,
                  {
                    ...fixtureConnections[0],
                    id: "connection_facebook",
                    profileId: "page",
                    platform: "FACEBOOK",
                    displayName: "Example Page",
                    username: "examplepage",
                  },
                ]
              : config.linkedinPost
                ? fixtureConnections.map((account) =>
                    account.platform === "LINKEDIN"
                      ? { ...account, accountType: config.linkedinPost }
                      : account
                  )
                : config.pinterestPost || config.snapchatPost
                  ? fixtureConnections.map((connection) =>
                      connection.id === "connection_x"
                        ? {
                            ...connection,
                            platform: config.snapchatPost
                              ? "SNAPCHAT"
                              : "PINTEREST",
                          }
                        : connection
                    )
                  : fixtureConnections
      );
    } else if (listEndpoint.test(url.pathname)) {
      body = list();
    } else {
      unhandled.push(`${init?.method ?? "GET"} ${url.pathname}`);
      status = 501;
      body = { message: `Missing fixture: ${url.pathname}` };
    }
    entry.end = performance.now();
    pending--;
    return Response.json(body, { status });
  };
  window.fetch = new Proxy(window.fetch, {
    apply: (_target, _thisArg, [input, init]) => fixtureFetch(input, init),
  });
}
