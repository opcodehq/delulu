import { readFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import {
  ConnectionStore,
  facebookPermalink,
  getConnection,
  verifyPrivateYouTubeVideo,
} from "@delulu/connections";
import { confirmedPublication, runPublish } from "@delulu/connections/worker";
import {
  contentFingerprint,
  JobId,
  MediaId,
  makeId,
  makeTokenCipher,
  normalizePostgresUrl,
  PostGroupId,
  PostId,
  PostTargetId,
  TokenCipher,
} from "@delulu/core";
import { blueskyPostUri } from "@delulu/core/publishing/bluesky";
import {
  facebookLinkIssue,
  facebookStoryIssue,
  facebookStoryMediaIssue,
} from "@delulu/core/publishing/facebook";
import { googleBusinessSubmissionIssues } from "@delulu/core/publishing/google-business";
import { instagramContentIssue } from "@delulu/core/publishing/instagram";
import {
  isLinkedInPage,
  linkedInAudienceIssue,
  linkedInContentIssue,
} from "@delulu/core/publishing/linkedin";
import { pinterestContentIssue } from "@delulu/core/publishing/pin-content";
import {
  blueskyPostRef,
  SocialPublishInputSchema,
  type SocialPublishInputType,
} from "@delulu/core/publishing/post";
import { spotlightFileValid } from "@delulu/core/publishing/snapchat";
import {
  threadsPreviewIssue,
  threadsSequenceIssue,
} from "@delulu/core/publishing/threads";
import { tikTokSubmissionIssue } from "@delulu/core/publishing/tiktok";
import {
  parseTwitterPostId,
  validateTwitterContent,
} from "@delulu/core/publishing/twitter";
import { youtubeContentIssue } from "@delulu/core/publishing/youtube";
import { makePostgresConnectionStore } from "@delulu/db";
import { makePostgresTypes } from "@delulu/db/postgres-types";
import {
  DeploymentConfig,
  EntitlementPolicy,
  JobService,
  JobTransport,
} from "@delulu/services";
import { PgClient } from "@effect/sql-pg";
import { Effect, String as EffectString, Layer, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { publishTarget } from "./publish-target";
import { resolveMediaUrls } from "./resolve-media-urls";

const DEFAULT_CASES = [
  "instagram-reel",
  "instagram-carousel",
  "instagram-single-image",
  "instagram-multi-image",
  "twitter-single-text",
  "twitter-thread",
  "twitter-video",
  "twitter-multiple-images",
  "twitter-single-image",
  "linkedin-pdf",
  "linkedin-ppt",
  "linkedin-image",
  "linkedin-video",
  "tiktok-video",
  "tiktok-photo-carousel",
] as const;
const AVAILABLE_CASES = [
  ...DEFAULT_CASES,
  "snapchat-spotlight",
  "google_business-update",
  "google_business-event",
  "google_business-offer",
  "farcaster-text",
  "farcaster-channel",
  "farcaster-images",
  "bluesky-text",
  "bluesky-images",
  "bluesky-video",
  "bluesky-thread",
  "bluesky-card",
  "bluesky-reply",
  "bluesky-quote",
  "pinterest-image",
  "pinterest-video",
  "twitter-article",
  "twitter-poll",
  "twitter-quote",
  "twitter-reply",
  "twitter-gif",
  "threads-text",
  "threads-image",
  "threads-video",
  "threads-mixed-carousel",
  "threads-sequence",
  "facebook-text",
  "facebook-link",
  "facebook-photo",
  "facebook-album",
  "facebook-reel",
  "facebook-photo-story",
  "facebook-video-story",
  "youtube-private",
  "instagram-story",
  "instagram-trial-reel",
  "instagram-mixed-carousel",
  "linkedin-text",
  "linkedin-mentions",
  "linkedin-poll",
  "linkedin-article",
  "linkedin-reshare",
] as const;
const PDF_URL = /\.pdf(?:$|[?#])/i;
const PPT_URL = /\.pptx?(?:$|[?#])/i;
const PNG_URL = /\.png(?:$|[?#])/i;
const RUN_ID = /^[a-zA-Z0-9_-]{6,80}$/;
const HTTPS_URL = /^https:\/\//;

const PublishablePlatform = z.enum([
  "GOOGLE_BUSINESS",
  "FARCASTER",
  "SNAPCHAT",
  "BLUESKY",
  "FACEBOOK",
  "INSTAGRAM",
  "TWITTER",
  "LINKEDIN",
  "TIKTOK",
  "THREADS",
  "PINTEREST",
  "YOUTUBE",
]);
const profileId = z
  .string()
  .regex(/^[1-9][0-9]*$/)
  .optional();
const LiveCase = z.object({
  name: z.enum(AVAILABLE_CASES),
  platform: PublishablePlatform,
  connectionId: z.string().min(1),
  blueskyDid: z
    .string()
    .refine((did) =>
      blueskyPostUri.test(`at://${did}/app.bsky.feed.post/check`)
    )
    .optional(),
  googleBusinessAccount: z
    .string()
    .regex(/^accounts\/[A-Za-z0-9_-]+$/)
    .optional(),
  googleBusinessLocation: z
    .string()
    .regex(/^locations\/[A-Za-z0-9_-]+$/)
    .optional(),
  snapchatProfileId: z.string().uuid().optional(),
  farcasterFid: profileId,
  pageId: profileId,
  youtubeChannelId: z
    .string()
    .regex(/^[A-Za-z0-9_-]+$/)
    .optional(),
  linkedinProfileId: z
    .string()
    .regex(/^(?:urn:li:(?:person|organization):)?[A-Za-z0-9_-]+$/)
    .optional(),
  linkedinTargetType: z.enum(["member", "organization"]).optional(),
  instagramProfileId: profileId,
  threadsProfileId: profileId,
  twitterProfileId: profileId,
  tiktokOpenId: z.string().regex(/^\S+$/).optional(),
  pinterestUsername: z.string().regex(/^\S+$/).optional(),
  content: SocialPublishInputSchema,
});
const LiveManifest = z.object({ cases: z.array(LiveCase) });
type LiveCase = z.infer<typeof LiveCase>;

const enabled = process.env.DELULU_LIVE_PUBLISH === "CONFIRM";
const liveDescribe = enabled ? describe : describe.skip;

const requiredEnv = (name: string): string => {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is required for live publishing`);
  }
  return value;
};

const selectedCaseNames = (): (typeof AVAILABLE_CASES)[number][] => {
  const configured = process.env.DELULU_LIVE_CASES;
  if (!configured) {
    return [...DEFAULT_CASES];
  }
  const names = configured
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
  const unknown = names.filter(
    (name) =>
      !AVAILABLE_CASES.includes(name as (typeof AVAILABLE_CASES)[number])
  );
  if (unknown.length > 0) {
    throw new Error(`Unknown live publishing cases: ${unknown.join(", ")}`);
  }
  if (names.length === 0) {
    throw new Error("DELULU_LIVE_CASES must select at least one case");
  }
  return [...new Set(names)] as (typeof AVAILABLE_CASES)[number][];
};

const mediaTypes = (entry: LiveCase) =>
  entry.content.content.flatMap((segment) =>
    segment.media.map((media) => media.mediaType)
  );

const assertLinkedInFormat = (entry: LiveCase, forPublication: boolean) => {
  const provider = entry.content.providerSettings;
  if (
    !(entry.linkedinProfileId && entry.linkedinTargetType) ||
    provider?.type !== "LINKEDIN" ||
    entry.content.socialProviderId !== entry.connectionId ||
    provider.socialProviderId !== entry.connectionId ||
    (entry.linkedinTargetType === "member" &&
      entry.linkedinProfileId.startsWith("urn:li:organization:")) ||
    (entry.linkedinTargetType === "organization" &&
      entry.linkedinProfileId.startsWith("urn:li:person:"))
  ) {
    throw new Error("Select a LinkedIn member or Page and matching connection");
  }
  const settings = provider.settings;
  const audience = linkedInAudienceIssue(
    settings.visibility,
    entry.linkedinTargetType === "organization"
  );
  if (audience) {
    throw new Error(audience);
  }
  const issue = linkedInContentIssue(
    settings,
    entry.content.content[0]?.media,
    entry.content.content[0]?.text ?? ""
  );
  if (issue) {
    throw new Error(issue.message);
  }
  if (
    Boolean(settings.mentions) !== (entry.name === "linkedin-mentions") ||
    Boolean(settings.reshareOf) !== (entry.name === "linkedin-reshare") ||
    Boolean(settings.poll) !== (entry.name === "linkedin-poll") ||
    Boolean(settings.card) !== (entry.name === "linkedin-article")
  ) {
    throw new Error("LinkedIn settings do not match the selected format");
  }
  if (
    forPublication &&
    (entry.linkedinProfileId === "example-member" ||
      entry.content.content.some((segment) =>
        segment.media.some(
          (item) =>
            isExampleUrl(item.url) ||
            isExampleUrl(item.thumbnailBucketUrl ?? undefined)
        )
      ) ||
      settings.mentions?.some((item) => item.urn === "urn:li:organization:1") ||
      settings.reshareOf === "urn:li:share:1" ||
      settings.card?.uri === "https://example.test/release")
  ) {
    throw new Error(
      "Replace the example LinkedIn author, source and media before publishing"
    );
  }
};

function isExampleUrl(value: string | undefined) {
  if (!(value && URL.canParse(value))) {
    return false;
  }
  const host = new URL(value).hostname;
  return host === "example.test" || host.endsWith(".example.test");
}

function verificationProfile(entry: LiveCase) {
  if (entry.platform === "SNAPCHAT") {
    return entry.snapchatProfileId;
  }
  if (entry.platform === "FARCASTER") {
    return entry.farcasterFid;
  }
  if (entry.platform === "GOOGLE_BUSINESS") {
    return entry.googleBusinessLocation;
  }
  if (entry.platform === "BLUESKY") {
    return entry.blueskyDid;
  }
  if (entry.platform === "PINTEREST") {
    return entry.pinterestUsername;
  }
  if (entry.platform === "FACEBOOK") {
    return entry.pageId;
  }
  if (entry.platform === "INSTAGRAM") {
    return entry.instagramProfileId;
  }
  if (entry.platform === "LINKEDIN") {
    return entry.linkedinProfileId;
  }
  if (entry.platform === "YOUTUBE") {
    return entry.youtubeChannelId;
  }
  if (entry.platform === "THREADS") {
    return entry.threadsProfileId;
  }
  if (entry.platform === "TWITTER") {
    return entry.twitterProfileId;
  }
  if (entry.platform === "TIKTOK") {
    return entry.tiktokOpenId;
  }
}

// Profile selection can change after manifest validation and before the worker
// loads the account. Keep the worker's lease and authorization guard as well.
function profileAccess(
  selectedProfileId: string,
  active: Parameters<typeof runPublish>[1]["isPublishActive"]
) {
  return async (profileId: string) =>
    profileId === selectedProfileId && !!active && (await active(profileId));
}

function profileProgress(
  selectedProfileId: string,
  persist: NonNullable<Parameters<typeof runPublish>[1]["persistProviderState"]>
): typeof persist {
  return async (state, guard) => {
    if (guard && guard.beforePublishTo !== selectedProfileId) {
      throw new Error("Selected profile changed during verification");
    }
    await persist(state, guard);
  };
}

function facebookKind(entry: LiveCase) {
  if (entry.name.endsWith("-story")) {
    return "story";
  }
  return entry.name === "facebook-reel" ? "reel" : "feed";
}

function assertPageFormat(entry: LiveCase, forPublication: boolean) {
  const provider = entry.content.providerSettings;
  if (
    !entry.pageId ||
    provider?.type !== "FACEBOOK" ||
    provider.settings.privacy !== "PUBLIC" ||
    entry.content.socialProviderId !== entry.connectionId ||
    provider.socialProviderId !== entry.connectionId
  ) {
    throw new Error("Select the public Facebook Page and matching connection");
  }
  const { settings } = provider;
  const segments = entry.content.content;
  if (
    segments.length !== 1 ||
    Boolean(settings.shareToStory) !== (facebookKind(entry) === "story") ||
    Boolean(settings.destinationLink) !== (entry.name === "facebook-link") ||
    facebookStoryIssue(settings, segments) ||
    facebookLinkIssue(settings.destinationLink, segments)
  ) {
    throw new Error("Facebook settings do not match the selected format");
  }
  if (
    (entry.name === "facebook-photo" || entry.name === "facebook-album") &&
    segments[0]!.media.some((image) => !image.altText?.trim())
  ) {
    throw new Error("Provide alt text for each Facebook verification photo");
  }
  const sources = [
    settings.destinationLink,
    ...segments[0]!.media.map((item) => item.url),
  ];
  if (
    forPublication &&
    (entry.pageId === "1" ||
      entry.connectionId === "connection_facebook" ||
      sources.some(isExampleUrl))
  ) {
    throw new Error(
      "Replace the example Page, connection, link and media before publishing"
    );
  }
}

function assertBusinessFormat(entry: LiveCase, forPublication: boolean) {
  const provider = entry.content.providerSettings;
  if (
    !(entry.googleBusinessAccount && entry.googleBusinessLocation) ||
    provider?.type !== "GOOGLE_BUSINESS" ||
    provider.socialProviderId !== entry.connectionId ||
    entry.content.socialProviderId !== entry.connectionId
  ) {
    throw new Error(
      "Select a matching Business Profile account, location and connection"
    );
  }
  const settings = provider.settings;
  const topic =
    entry.name === "google_business-update"
      ? "STANDARD"
      : entry.name === "google_business-event"
        ? "EVENT"
        : "OFFER";
  if (settings.topicType !== topic || entry.content.content[0]?.order !== 0) {
    throw new Error(
      "Business Profile topic or order does not match the selected case"
    );
  }
  const issues = googleBusinessSubmissionIssues(
    settings,
    entry.content.content,
    (item) => item.mediaType
  );
  if (issues.length) {
    throw new Error(issues.join(". "));
  }
  if (
    forPublication &&
    (entry.googleBusinessAccount === "accounts/example" ||
      entry.googleBusinessLocation === "locations/example" ||
      entry.connectionId === "connection_google_business" ||
      isExampleUrl(settings.callToActionUrl) ||
      isExampleUrl(settings.offerRedeemUrl) ||
      settings.offerCouponCode === "EXAMPLE" ||
      entry.content.content.some((segment) =>
        segment.media.some((item) => isExampleUrl(item.url))
      ))
  ) {
    throw new Error(
      "Replace example Business Profile destination, terms, links and photo"
    );
  }
}

// Read the approved location and manager again when the publisher loads or
// refreshes credentials. The worker still checks the active lease before create.
function matchesDestination(
  entry: LiveCase,
  profile: {
    profileId?: string | null;
    linkedinTargetType?: string | null;
    googleBusinessAccount?: string | null;
  }
) {
  const expected = verificationProfile(entry);
  if (!expected || profile.profileId !== expected) {
    return false;
  }
  if (entry.platform === "LINKEDIN") {
    return (
      entry.linkedinTargetType ===
      (isLinkedInPage(expected, profile.linkedinTargetType)
        ? "organization"
        : "member")
    );
  }
  return (
    entry.platform !== "GOOGLE_BUSINESS" ||
    profile.googleBusinessAccount === entry.googleBusinessAccount
  );
}

function destinationVerificationStore(
  entry: LiveCase,
  store: Layer.Layer<ConnectionStore>
) {
  return Layer.effect(
    ConnectionStore,
    Effect.map(ConnectionStore, (original) =>
      ConnectionStore.of({
        ...original,
        getSocialProviderWithDecryptedTokens: (id) =>
          original
            .getSocialProviderWithDecryptedTokens(id)
            .pipe(
              Effect.map((profile) =>
                profile &&
                id === entry.connectionId &&
                profile._id === id &&
                profile.socialType === entry.platform &&
                matchesDestination(entry, profile)
                  ? profile
                  : null
              )
            ),
      })
    )
  ).pipe(Layer.provide(store));
}

function assertCastFormat(entry: LiveCase, forPublication: boolean) {
  const provider = entry.content.providerSettings;
  const cast = entry.content.content[0];
  if (
    !(entry.farcasterFid && Number.isSafeInteger(Number(entry.farcasterFid))) ||
    provider?.type !== "FARCASTER" ||
    provider.socialProviderId !== entry.connectionId ||
    entry.content.socialProviderId !== entry.connectionId ||
    cast?.order !== 0 ||
    entry.content.content.length !== 1
  ) {
    throw new Error(
      "Select a Farcaster FID and matching connection for a single cast"
    );
  }
  const channel = provider.settings.channelId?.trim();
  if (Boolean(channel) !== (entry.name === "farcaster-channel")) {
    throw new Error(
      "Farcaster channel does not match the selected destination"
    );
  }
  if (
    forPublication &&
    (entry.connectionId === "connection_farcaster" ||
      entry.farcasterFid === "1" ||
      channel === "example-channel" ||
      cast.media.some((media) => isExampleUrl(media.url)))
  ) {
    throw new Error("Replace example Farcaster identity, channel and media");
  }
}

function assertBlueskyFormat(entry: LiveCase, forPublication: boolean) {
  const provider = entry.content.providerSettings;
  const segments = entry.content.content;
  if (
    !entry.blueskyDid ||
    provider?.type !== "BLUESKY" ||
    provider.socialProviderId !== entry.connectionId ||
    entry.content.socialProviderId !== entry.connectionId
  ) {
    throw new Error("Select the Bluesky DID and matching connection");
  }
  const { reference, card, replyDisabled } = provider.settings;
  const expectedReference =
    entry.name === "bluesky-quote"
      ? "quote"
      : entry.name === "bluesky-reply"
        ? "reply"
        : undefined;
  if (
    replyDisabled ||
    reference?.kind !== expectedReference ||
    Boolean(card) !== (entry.name === "bluesky-card") ||
    segments.some(
      (segment, index) =>
        segment.order !== index ||
        !(segment.text.trim() || segment.media.length)
    )
  ) {
    throw new Error(
      "Bluesky settings or segment order do not match the selected format"
    );
  }
  const exampleDid = "did:plc:abcdefghijklmnopqrstuvwx";
  if (
    forPublication &&
    (entry.blueskyDid === exampleDid ||
      entry.connectionId === "connection_bluesky" ||
      isExampleUrl(card?.uri) ||
      (reference &&
        [reference.post, reference.root].some(
          (ref) =>
            ref.uri.startsWith(`at://${exampleDid}/`) ||
            ref.cid === "bafyrei" + "a".repeat(52)
        )) ||
      segments.some((segment) =>
        segment.media.some((media) => isExampleUrl(media.url))
      ))
  ) {
    throw new Error(
      "Replace example Bluesky identity, references, links and media"
    );
  }
}

const gifUrl = /\.gif(?:[?#]|$)/i;
function assertTwitterFormat(entry: LiveCase, forPublication: boolean) {
  const provider = entry.content.providerSettings;
  const segments = entry.content.content;
  if (
    !entry.twitterProfileId ||
    provider?.type !== "TWITTER" ||
    provider.socialProviderId !== entry.connectionId ||
    entry.content.socialProviderId !== entry.connectionId
  ) {
    throw new Error("Select the X profile and matching connection");
  }
  const settings = provider.settings;
  const issue = validateTwitterContent(settings, segments)[0];
  if (issue) {
    throw new Error(issue);
  }
  const parent = parseTwitterPostId(settings.replyToTweetId ?? "");
  const quote = parseTwitterPostId(settings.quoteTweetId ?? "");
  const media = segments.flatMap((segment) => segment.media);
  if (
    (entry.name === "twitter-poll") !== Boolean(settings.poll) ||
    (entry.name === "twitter-reply") !== Boolean(parent) ||
    (entry.name === "twitter-quote") !== Boolean(quote) ||
    (entry.name === "twitter-article") !== (settings.format === "article") ||
    (entry.name === "twitter-gif") !==
      media.some((item) => gifUrl.test(item.url ?? "")) ||
    segments.some(
      (segment, index) => segment.order !== index || !segment.text.trim()
    ) ||
    media.some((item) => item.mediaType === "IMAGE" && !item.altText?.trim())
  ) {
    throw new Error(
      "Check the X format, text, segment order and image descriptions"
    );
  }
  if (
    forPublication &&
    (entry.twitterProfileId === "1" ||
      entry.connectionId === "connection_twitter" ||
      parent === "1" ||
      quote === "1" ||
      media.some((item) => isExampleUrl(item.url)))
  ) {
    throw new Error(
      "Replace the example X profile, connection, source post and media before publishing"
    );
  }
}

function assertThreadsFormat(entry: LiveCase, forPublication: boolean) {
  const provider = entry.content.providerSettings;
  const segments = entry.content.content;
  if (
    !entry.threadsProfileId ||
    provider?.type !== "THREADS" ||
    provider.socialProviderId !== entry.connectionId ||
    entry.content.socialProviderId !== entry.connectionId
  ) {
    throw new Error("Select the Threads profile and matching connection");
  }
  const preview = provider.settings.previewLink;
  const issue =
    threadsPreviewIssue(preview, Boolean(segments[0]?.media.length)) ??
    threadsSequenceIssue(segments, (item) => item.mediaType);
  if (issue) {
    throw new Error(issue);
  }
  if (segments.some((segment, index) => segment.order !== index)) {
    throw new Error("Threads segments must be in zero-based order");
  }
  if (
    forPublication &&
    (entry.threadsProfileId === "1" ||
      entry.connectionId === "connection_threads" ||
      isExampleUrl(preview) ||
      segments.some((segment) =>
        segment.media.some((item) => isExampleUrl(item.url))
      ))
  ) {
    throw new Error(
      "Replace the example Threads profile, connection, preview and media before publishing"
    );
  }
}

function assertPinFormat(entry: LiveCase, forPublication: boolean) {
  const provider = entry.content.providerSettings;
  const segment = entry.content.content[0];
  const media = segment?.media[0];
  const video = entry.name === "pinterest-video";
  if (
    !entry.pinterestUsername ||
    provider?.type !== "PINTEREST" ||
    provider.socialProviderId !== entry.connectionId ||
    entry.content.socialProviderId !== entry.connectionId
  ) {
    throw new Error("Select the matching Pinterest username and connection");
  }
  const { boardId, boardSectionId, destinationLink } = provider.settings;
  const issue = pinterestContentIssue(
    entry.content.content,
    (item) => item.mediaType
  );
  if (issue) {
    throw new Error(issue);
  }
  if (
    !boardId ||
    Boolean(boardSectionId) !== video ||
    !destinationLink ||
    !segment?.title?.trim() ||
    !segment.text.trim() ||
    !media?.altText?.trim() ||
    segment.order !== 0 ||
    media.thumbnailTimestamp !== undefined ||
    Boolean(media.thumbnailBucketUrl) !== video ||
    (video && !media.thumbnailBucketUrl?.startsWith("https://"))
  ) {
    throw new Error(
      "Check the Pin board, section, title, description, link, alt text and cover"
    );
  }
  if (
    forPublication &&
    (entry.pinterestUsername === "example_pinner" ||
      entry.connectionId === "connection_pinterest" ||
      boardId === "1" ||
      boardSectionId === "2" ||
      [destinationLink, media.url, media.thumbnailBucketUrl].some(isExampleUrl))
  ) {
    throw new Error(
      "Replace the example Pinterest account, board, section, destination and media"
    );
  }
}

function runVerificationSteps(
  entry: LiveCase,
  step: () => Promise<number | null>
) {
  return entry.name === "pinterest-video" ||
    entry.name === "facebook-video-story" ||
    entry.name === "facebook-reel" ||
    entry.platform === "YOUTUBE" ||
    entry.platform === "INSTAGRAM" ||
    entry.platform === "GOOGLE_BUSINESS"
    ? runProcessingSteps(step)
    : step();
}

async function runProcessingSteps(step: () => Promise<number | null>) {
  const deadline = Date.now() + 6 * 60_000;
  for (let attempt = 0; attempt < 31; attempt++) {
    const next = await step();
    if (next === null) {
      return null;
    }
    if (!Number.isSafeInteger(next) || next <= 0 || next >= deadline) {
      break;
    }
    await new Promise((resolve) =>
      setTimeout(resolve, Math.max(0, next - Date.now()))
    );
    if (Date.now() >= deadline) {
      break;
    }
  }
  throw new Error(
    "Provider processing incomplete. Inspect the existing run before continuing."
  );
}

function verificationReceipt(receipt: unknown) {
  const state = z.record(z.string(), z.unknown()).parse(receipt);
  const execution = z
    .object({
      status: z.literal("PUBLISHED"),
      result: z.object({
        postId: z.string(),
        platformId: z.string(),
        platformPostId: z.string(),
        platformPostUrl: z.string(),
        postedAt: z.coerce.date(),
      }),
    })
    .optional()
    .parse(state.executionOutcome);
  return { state, execution };
}
function assertMediaReceipt(
  entry: LiveCase,
  target: {
    receipt: unknown;
    postId: string;
    platformPostId: string | null;
    platformPostUrl?: string | null;
  }
) {
  const { state, execution } = verificationReceipt(target.receipt);
  const saved = confirmedPublication(
    entry.platform,
    {
      platform: entry.platform,
      values: entry.content.providerSettings?.settings ?? {},
    },
    state,
    entry.content.content.length,
    {
      postId: target.postId,
      connectionId: entry.connectionId,
      profileId: verificationProfile(entry),
      linkedinTargetType: entry.linkedinTargetType,
      username: null,
      terminal: true,
    },
    execution?.result
  );
  if (entry.platform === "LINKEDIN") {
    if (
      state.platform !== "LINKEDIN" ||
      !saved ||
      saved.platformPostId !== target.platformPostId ||
      saved.platformPostUrl !== target.platformPostUrl ||
      (execution && execution.result.platformPostUrl !== saved.platformPostUrl)
    ) {
      throw new Error("Missing or mismatched LinkedIn receipt");
    }
    return;
  }
  if (entry.platform === "YOUTUBE") {
    const thumbnail = entry.content.content[0]?.media[0]?.thumbnailBucketUrl;
    if (
      !saved ||
      saved.platformPostId !== target.platformPostId ||
      saved.platformPostUrl !== target.platformPostUrl ||
      (execution &&
        execution.result.platformPostUrl !== saved.platformPostUrl) ||
      (thumbnail &&
        (state.youtubeThumbnailComplete !== true ||
          state.youtubeThumbnailError !== undefined))
    ) {
      throw new Error("Missing or mismatched YouTube receipt");
    }
    return;
  }
  if (
    !(state.profileId && saved) ||
    saved.platformPostId !== target.platformPostId ||
    (execution && saved.platformPostUrl !== (target.platformPostUrl ?? ""))
  ) {
    throw new Error("Missing or mismatched Instagram receipt");
  }
}

function assertTikTokReceipt(
  entry: LiveCase,
  target: {
    receipt: unknown;
    postId: string;
    platformPostId: string | null;
    platformPostUrl: string | null;
  }
) {
  assertPrivateTikTok(entry, entry.content.providerSettings);
  const { state, execution } = verificationReceipt(target.receipt);
  const saved = confirmedPublication(
    "TIKTOK",
    { platform: "TIKTOK", values: entry.content.providerSettings?.settings },
    state,
    1,
    {
      postId: target.postId,
      connectionId: entry.connectionId,
      profileId: entry.tiktokOpenId,
      username: null,
    },
    execution?.result
  );
  if (
    !state.tiktokTarget ||
    state.tiktokPublicPostId !== undefined ||
    state.tiktokStatus !== "PUBLISH_COMPLETE" ||
    !saved ||
    saved.platformPostId !== target.platformPostId ||
    target.platformPostUrl ||
    execution?.result.platformPostUrl
  ) {
    throw new Error("Missing or mismatched private TikTok receipt");
  }
}

function assertPinReceipt(
  entry: LiveCase,
  target: {
    receipt: unknown;
    postId: string;
    platformPostId: string | null;
    platformPostUrl: string | null;
  }
) {
  const { state, execution } = verificationReceipt(target.receipt);
  const saved = confirmedPublication(
    "PINTEREST",
    { platform: "PINTEREST", values: entry.content.providerSettings?.settings },
    state,
    1,
    {
      postId: target.postId,
      connectionId: entry.connectionId,
      profileId: entry.pinterestUsername,
      username: entry.pinterestUsername,
    },
    execution?.result
  );
  if (
    state.stage !== "pinterest_published" ||
    !entry.pinterestUsername ||
    state.profileId !== entry.pinterestUsername ||
    !saved ||
    saved.platformPostId !== target.platformPostId ||
    saved.platformPostUrl !== target.platformPostUrl ||
    (execution && execution.result.platformPostUrl !== target.platformPostUrl)
  ) {
    throw new Error("Missing or mismatched Pinterest receipt");
  }
}

function assertBusinessReceipt(
  entry: LiveCase,
  target: {
    receipt: unknown;
    postId: string;
    platformPostId: string | null;
    platformPostUrl: string | null;
  }
) {
  const { state, execution } = verificationReceipt(target.receipt);
  const saved = confirmedPublication(
    "GOOGLE_BUSINESS",
    {
      platform: "GOOGLE_BUSINESS",
      values: entry.content.providerSettings?.settings,
    },
    state,
    entry.content.content.length,
    {
      postId: target.postId,
      connectionId: entry.connectionId,
      profileId: entry.googleBusinessLocation,
      googleBusinessAccount: entry.googleBusinessAccount,
      username: null,
    },
    execution?.result
  );
  if (
    !saved ||
    saved.platformPostId !== target.platformPostId ||
    saved.platformPostUrl !== target.platformPostUrl ||
    !(state.platform === "GOOGLE_BUSINESS" || state.googleBusinessTarget)
  ) {
    throw new Error("Missing or mismatched Business Profile receipt");
  }
}

function assertSinglePublicationReceipt(
  entry: LiveCase,
  target: {
    receipt: unknown;
    postId: string;
    platformPostId: string | null;
    platformPostUrl: string | null;
  }
) {
  const { state, execution } = verificationReceipt(target.receipt);
  const saved = confirmedPublication(
    entry.platform,
    {
      platform: entry.platform,
      values: entry.content.providerSettings?.settings,
    },
    state,
    1,
    {
      postId: target.postId,
      connectionId: entry.connectionId,
      profileId: verificationProfile(entry),
      username: null,
    },
    execution?.result
  );
  if (
    (entry.platform === "FARCASTER" && state.platform !== "FARCASTER") ||
    !saved ||
    saved.platformPostId !== target.platformPostId ||
    saved.platformPostUrl !== target.platformPostUrl
  ) {
    throw new Error(
      entry.platform === "SNAPCHAT"
        ? "Missing or mismatched Spotlight receipt"
        : "Missing or mismatched Farcaster receipt"
    );
  }
}

function assertBlueskyReceipt(
  entry: LiveCase,
  target: {
    receipt: unknown;
    postId: string;
    platformPostId: string | null;
    platformPostUrl: string | null;
  }
) {
  const { state, execution } = verificationReceipt(target.receipt);
  const saved = confirmedPublication(
    "BLUESKY",
    { platform: "BLUESKY", values: entry.content.providerSettings?.settings },
    state,
    entry.content.content.length,
    {
      postId: target.postId,
      connectionId: entry.connectionId,
      profileId: entry.blueskyDid,
      username: null,
    },
    execution?.result
  );
  if (
    !(state.blueskyTarget && saved) ||
    saved.platformPostId !== target.platformPostId ||
    saved.platformPostUrl !== target.platformPostUrl ||
    !z.array(blueskyPostRef).safeParse(state.blueskyReceipts).success
  ) {
    throw new Error("Missing or mismatched Bluesky receipt");
  }
}

function assertSequenceReceipt(
  entry: LiveCase,
  target: {
    receipt: unknown;
    postId: string;
    platformPostId: string | null;
    platformPostUrl?: string | null;
  }
) {
  const { state, execution } = verificationReceipt(target.receipt);
  const segmentCount = entry.content.content.length;
  const owner = {
    postId: target.postId,
    connectionId: entry.connectionId,
    profileId: verificationProfile(entry),
    username: null,
  };
  const saved = confirmedPublication(
    entry.platform,
    {
      platform: entry.platform,
      values: entry.content.providerSettings?.settings,
    },
    state,
    segmentCount,
    owner,
    execution?.result
  );
  const binding =
    entry.name === "twitter-article" ? state.articleTarget : state.threadTarget;
  if (
    !(binding && saved) ||
    saved.platformPostId !== target.platformPostId ||
    (entry.platform === "TWITTER" &&
      (!target.platformPostUrl?.startsWith("https://") ||
        parseTwitterPostId(target.platformPostUrl) !== saved.platformPostId))
  ) {
    throw new Error(
      entry.platform === "THREADS"
        ? "Missing or mismatched Threads segment receipts"
        : "Missing or mismatched X publication receipt"
    );
  }
}

function assertLinkedInDispatch(
  entry: LiveCase,
  provider: SocialPublishInputType["providerSettings"]
) {
  if (
    provider?.type !== "LINKEDIN" ||
    provider.socialProviderId !== entry.connectionId ||
    !isDeepStrictEqual(
      provider.settings,
      entry.content.providerSettings?.settings
    )
  ) {
    throw new Error("LinkedIn settings changed before dispatch");
  }
}

function assertPrivateYouTube(
  entry: LiveCase,
  provider: SocialPublishInputType["providerSettings"]
) {
  if (
    !entry.youtubeChannelId ||
    provider?.type !== "YOUTUBE" ||
    provider.settings.privacy !== "PRIVATE" ||
    entry.content.socialProviderId !== entry.connectionId ||
    provider.socialProviderId !== entry.connectionId
  ) {
    throw new Error("Select a matching YouTube channel and private video");
  }
}

function assertPrivateTikTok(
  entry: LiveCase,
  provider: SocialPublishInputType["providerSettings"]
) {
  if (
    !entry.tiktokOpenId ||
    provider?.type !== "TIKTOK" ||
    entry.content.socialProviderId !== entry.connectionId ||
    provider.socialProviderId !== entry.connectionId
  ) {
    throw new Error("Select a TikTok creator and matching connection");
  }
  if (provider.settings.privacy !== "SELF_ONLY") {
    throw new Error("TikTok verification requires SELF_ONLY");
  }
  const segment = entry.content.content[0];
  const issue = tikTokSubmissionIssue(
    segment,
    segment?.media.map((item) => item.mediaType) ?? [],
    provider.settings
  );
  if (issue) {
    throw new Error(issue);
  }
}

const assertCaseShape = (entry: LiveCase, forPublication = false): void => {
  if (entry.platform === "GOOGLE_BUSINESS") {
    assertBusinessFormat(entry, forPublication);
  }
  if (entry.platform === "SNAPCHAT") {
    const provider = entry.content.providerSettings;
    const segment = entry.content.content[0];
    const media = segment?.media[0];
    if (
      !entry.snapchatProfileId ||
      provider?.type !== "SNAPCHAT" ||
      provider.socialProviderId !== entry.connectionId ||
      entry.content.socialProviderId !== entry.connectionId
    ) {
      throw new Error(
        "Select a matching Spotlight connection and public profile"
      );
    }
    if (
      segment?.order !== 0 ||
      media?.durationSeconds === undefined ||
      media.thumbnailTimestamp !== undefined ||
      media.thumbnailBucketUrl ||
      media.thumbnailBucketKey ||
      media.thumbnailMediaId
    ) {
      throw new Error(
        "Spotlight requires a video with a declared duration and no custom thumbnail"
      );
    }
    if (
      forPublication &&
      (entry.connectionId === "connection_snapchat" ||
        entry.snapchatProfileId === "11111111-1111-4111-8111-111111111111" ||
        isExampleUrl(media.url))
    ) {
      throw new Error(
        "Replace example Spotlight connection, public profile and video"
      );
    }
  }
  const types = mediaTypes(entry);
  const segments = entry.content.content.length;
  if (entry.platform === "BLUESKY") {
    assertBlueskyFormat(entry, forPublication);
  }
  if (entry.platform === "FARCASTER") {
    assertCastFormat(entry, forPublication);
  }
  const expectedPlatform = entry.name.split("-")[0]?.toUpperCase();
  if (entry.platform !== expectedPlatform) {
    throw new Error(`${entry.name} must use ${expectedPlatform}`);
  }
  if (entry.platform === "FACEBOOK") {
    assertPageFormat(entry, forPublication);
  }
  if (entry.platform === "THREADS") {
    assertThreadsFormat(entry, forPublication);
  }
  if (entry.platform === "TWITTER") {
    assertTwitterFormat(entry, forPublication);
  }
  if (entry.platform === "PINTEREST") {
    assertPinFormat(entry, forPublication);
  }
  if (entry.platform === "INSTAGRAM") {
    const provider = entry.content.providerSettings;
    if (
      !entry.instagramProfileId ||
      entry.content.socialProviderId !== entry.connectionId ||
      (provider && provider.socialProviderId !== entry.connectionId)
    ) {
      throw new Error("Select an Instagram profile and matching connection");
    }
    if (forPublication && entry.instagramProfileId === "1") {
      throw new Error(
        "Replace the example Instagram profile before publishing"
      );
    }
    const settings =
      provider?.type === "INSTAGRAM" ? provider.settings : undefined;
    if (
      (provider && !settings) ||
      Boolean(settings?.shareToStory) !== (entry.name === "instagram-story") ||
      Boolean(settings?.trialReels) !==
        (entry.name === "instagram-trial-reel") ||
      instagramContentIssue(settings, entry.content.content)
    ) {
      throw new Error("Instagram settings do not match the selected format");
    }
  }
  if (entry.platform === "LINKEDIN") {
    assertLinkedInFormat(entry, forPublication);
  }
  const exact = (type: "IMAGE" | "VIDEO" | "DOCUMENT", count: number) =>
    types.length === count && types.every((value) => value === type);
  const multiple = (type: "IMAGE" | "VIDEO" | "DOCUMENT") =>
    types.length >= 2 && types.every((value) => value === type);

  const valid = (() => {
    switch (entry.name) {
      case "google_business-update":
        return exact("IMAGE", 1);
      case "google_business-event":
      case "google_business-offer":
        return types.length === 0;
      case "farcaster-images":
        return exact("IMAGE", 2);
      case "farcaster-text":
      case "farcaster-channel":
        return types.length === 0;
      case "bluesky-thread":
        return segments >= 2 && types.length === 0;
      case "bluesky-images":
        return segments === 1 && multiple("IMAGE");
      case "bluesky-card":
      case "bluesky-quote":
      case "bluesky-reply":
      case "bluesky-text":
      case "threads-text":
        return segments === 1 && types.length === 0;
      case "pinterest-image":
      case "threads-image":
        return segments === 1 && exact("IMAGE", 1);
      case "pinterest-video":
      case "snapchat-spotlight":
      case "bluesky-video":
      case "threads-video":
        return segments === 1 && exact("VIDEO", 1);
      case "threads-mixed-carousel":
        return (
          segments === 1 && types.includes("IMAGE") && types.includes("VIDEO")
        );
      case "threads-sequence":
        return segments >= 2;
      case "facebook-text":
      case "facebook-link":
        return (
          types.length === 0 && Boolean(entry.content.content[0]?.text.trim())
        );
      case "facebook-photo":
      case "facebook-photo-story":
        return exact("IMAGE", 1);
      case "facebook-album":
        return multiple("IMAGE");
      case "facebook-reel":
      case "facebook-video-story":
        return exact("VIDEO", 1);
      case "youtube-private": {
        const provider = entry.content.providerSettings;
        const segment = entry.content.content[0];
        const video = segment?.media[0];
        assertPrivateYouTube(entry, provider);
        if (
          forPublication &&
          (entry.youtubeChannelId === "UCexample" ||
            [video?.url, video?.thumbnailBucketUrl].some(isExampleUrl))
        ) {
          throw new Error("Replace the example YouTube channel and media");
        }
        return (
          provider?.type === "YOUTUBE" &&
          provider.settings.privacy === "PRIVATE" &&
          !!segment?.title?.trim() &&
          exact("VIDEO", 1) &&
          (!video?.thumbnailBucketUrl ||
            (URL.canParse(video.thumbnailBucketUrl) &&
              new URL(video.thumbnailBucketUrl).protocol === "https:")) &&
          !youtubeContentIssue(
            entry.content.content,
            (item) => item.mediaType,
            provider.settings.ageRestriction
          )
        );
      }
      case "instagram-story":
        return exact("VIDEO", 1) || exact("IMAGE", 1);
      case "instagram-trial-reel": {
        const provider = entry.content.providerSettings;
        return (
          provider?.type === "INSTAGRAM" &&
          provider.settings.graduationStrategy === "MANUAL" &&
          !provider.settings.shareToFeed &&
          exact("VIDEO", 1)
        );
      }
      case "instagram-mixed-carousel":
        return (
          segments === 1 && types.includes("IMAGE") && types.includes("VIDEO")
        );
      case "instagram-reel":
      case "twitter-video":
      case "linkedin-video":
      case "tiktok-video":
        return segments === 1 && exact("VIDEO", 1);
      case "instagram-carousel":
      case "instagram-multi-image":
      case "twitter-multiple-images":
      case "tiktok-photo-carousel":
        return segments === 1 && multiple("IMAGE");
      case "instagram-single-image":
      case "twitter-gif":
      case "twitter-single-image":
      case "linkedin-image":
        return segments === 1 && exact("IMAGE", 1);
      case "twitter-poll":
      case "twitter-reply":
      case "twitter-quote":
      case "twitter-single-text":
        return segments === 1 && types.length === 0;
      case "twitter-article":
        return segments === 1 && (types.length === 0 || exact("IMAGE", 1));
      case "linkedin-article":
        return (
          segments === 1 &&
          (types.length === 0 || exact("IMAGE", 1)) &&
          !!entry.content.content[0]?.text.trim()
        );
      case "linkedin-poll":
      case "linkedin-reshare":
      case "linkedin-mentions":
      case "linkedin-text":
        return (
          segments === 1 &&
          types.length === 0 &&
          !!entry.content.content[0]?.text.trim()
        );
      case "twitter-thread":
        return segments >= 2;
      case "linkedin-pdf":
        return (
          segments === 1 &&
          exact("DOCUMENT", 1) &&
          PDF_URL.test(entry.content.content[0]?.media[0]?.url ?? "")
        );
      case "linkedin-ppt":
        return (
          segments === 1 &&
          exact("DOCUMENT", 1) &&
          PPT_URL.test(entry.content.content[0]?.media[0]?.url ?? "")
        );
      default:
        return false;
    }
  })();
  if (!valid) {
    throw new Error(`${entry.name} does not contain its required media shape`);
  }
  // The worker validates native Articles with validateTwitterContent above.
  if (entry.name !== "twitter-article") {
    for (const segment of entry.content.content) {
      const validation = getConnection(entry.platform).rules.validate(segment);
      if (!validation.valid) {
        throw new Error(`${entry.name}: ${validation.errors.join("; ")}`);
      }
    }
  }
  if (entry.platform === "TIKTOK") {
    assertPrivateTikTok(entry, entry.content.providerSettings);
    if (
      forPublication &&
      (entry.tiktokOpenId === "example-creator" ||
        entry.connectionId === "connection_tiktok" ||
        entry.content.content.some((segment) =>
          segment.media.some((item) => isExampleUrl(item.url))
        ))
    ) {
      throw new Error("Replace example TikTok creator, connection and media");
    }
  }
  for (const segment of entry.content.content) {
    for (const media of segment.media) {
      if (
        !(media.url && URL.canParse(media.url)) ||
        new URL(media.url).protocol !== "https:"
      ) {
        throw new Error(
          `${entry.name} contains media without a valid HTTPS URL`
        );
      }
    }
  }
};

const firstByteRange = /^bytes 0-0\/(\d+)$/;
function mediaMetadata(response: Response) {
  const raw =
    response.status === 206
      ? firstByteRange.exec(response.headers.get("content-range") ?? "")?.[1]
      : response.headers.get("content-length");
  const bytes = Number(raw);
  return {
    sizeBytes: Number.isSafeInteger(bytes) && bytes > 0 ? bytes : 0,
    mimeType:
      response.headers
        .get("content-type")
        ?.split(";")[0]
        ?.trim()
        .toLowerCase() ?? "",
  };
}

const preflightMedia = async (manifest: z.infer<typeof LiveManifest>) => {
  const prepared = structuredClone(manifest);
  await Promise.all(
    prepared.cases.map((entry) => resolveMediaUrls(entry.content))
  );
  const gifs = new Set<string>();
  const stills = new Set<string>();
  const media = new Map<string, "IMAGE" | "VIDEO" | "DOCUMENT">();
  for (const entry of prepared.cases) {
    for (const segment of entry.content.content) {
      for (const item of segment.media) {
        media.set(item.url as string, item.mediaType);
        if (
          entry.platform === "TWITTER" &&
          item.mediaType === "IMAGE" &&
          item.url
        ) {
          const expected = entry.name === "twitter-gif" ? gifs : stills;
          expected.add(item.url);
        }
        if (
          (entry.platform === "YOUTUBE" || entry.platform === "PINTEREST") &&
          item.thumbnailBucketUrl
        ) {
          media.set(item.thumbnailBucketUrl, "IMAGE");
        }
      }
    }
  }
  const metadata = new Map<string, ReturnType<typeof mediaMetadata>>();
  await Promise.all(
    [...media].map(async ([url, type]) => {
      const response = await fetch(url, {
        method: "GET",
        headers: { Range: "bytes=0-0" },
        redirect: "follow",
      });
      await response.body?.cancel();
      if (!response.ok) {
        throw new Error(`Live media preflight failed (${response.status})`);
      }
      const info = mediaMetadata(response);
      metadata.set(url, info);
      const contentType = info.mimeType;
      if (gifs.has(url) && contentType !== "image/gif") {
        throw new Error("Expected X GIF media");
      }
      if (stills.has(url) && contentType === "image/gif") {
        throw new Error("Select the GIF case for animated X media");
      }
      const validType =
        (type === "IMAGE" && contentType.startsWith("image/")) ||
        (type === "VIDEO" && contentType.startsWith("video/")) ||
        (type === "DOCUMENT" &&
          (contentType.startsWith("application/") ||
            contentType === "binary/octet-stream"));
      if (!validType) {
        throw new Error(
          "Live media preflight returned an invalid content type"
        );
      }
    })
  );
  const verifiedMedia = new Map<string, ReturnType<typeof mediaMetadata>>();
  for (const entry of prepared.cases) {
    if (
      entry.platform !== "SNAPCHAT" &&
      (entry.platform !== "FACEBOOK" || facebookKind(entry) !== "story")
    ) {
      continue;
    }
    const item = entry.content.content[0]?.media[0];
    const info = item?.url ? metadata.get(item.url) : undefined;
    if (!(item && info)) {
      throw new Error("Missing media metadata for " + entry.name);
    }
    if (entry.platform === "SNAPCHAT") {
      if (!spotlightFileValid(info.mimeType, info.sizeBytes)) {
        throw new Error(
          "Spotlight requires an MP4 with a known size within the upload limit"
        );
      }
      verifiedMedia.set(entry.name, info);
      continue;
    }
    const issue = facebookStoryMediaIssue({
      ...info,
      mediaType: item.mediaType.toLowerCase(),
      width: null,
      height: null,
      durationSeconds: item.durationSeconds ?? null,
      altText: item.altText ?? null,
    });
    if (issue) {
      throw new Error(issue);
    }
    verifiedMedia.set(entry.name, info);
  }
  return verifiedMedia;
};

const mimeType = (url: string, type: "IMAGE" | "VIDEO" | "DOCUMENT") => {
  if (type === "IMAGE") {
    if (gifUrl.test(url)) {
      return "image/gif";
    }
    return PNG_URL.test(url) ? "image/png" : "image/jpeg";
  }
  if (type === "VIDEO") {
    return "video/mp4";
  }
  if (PDF_URL.test(url)) {
    return "application/pdf";
  }
  return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
};

const loadManifest = async (path: string | URL) =>
  LiveManifest.parse(JSON.parse(await readFile(path, "utf8")));

const requiresPublicUrl = (entry: LiveCase) =>
  entry.platform !== "THREADS" &&
  (entry.platform !== "FACEBOOK" || facebookKind(entry) === "reel") &&
  !(
    entry.platform === "TIKTOK" &&
    entry.content.providerSettings?.type === "TIKTOK" &&
    entry.content.providerSettings.settings.privacy === "SELF_ONLY"
  );

describe("live publishing manifest contract", () => {
  it("provides every required case with the correct platform and media shape", async () => {
    const manifest = await loadManifest(
      new URL("./live-publishing.manifest.example.json", import.meta.url)
    );
    expect(manifest.cases.map((entry) => entry.name).sort()).toEqual(
      [...AVAILABLE_CASES].sort()
    );
    for (const entry of manifest.cases) {
      expect(() => assertCaseShape(entry)).not.toThrow();
      expect(verificationProfile(entry), entry.name).toBeTruthy();
      expect(
        matchesDestination(entry, { profileId: "another-account" }),
        entry.name
      ).toBe(false);
    }
  });
});

describe("live publishing case selection", () => {
  const configuredLiveCases = process.env.DELULU_LIVE_CASES;

  afterEach(() => {
    if (configuredLiveCases === undefined) {
      Reflect.deleteProperty(process.env, "DELULU_LIVE_CASES");
    } else {
      process.env.DELULU_LIVE_CASES = configuredLiveCases;
    }
  });

  it("keeps public cast images stable and refuses private or temporary embeds", async () => {
    const { cases } = await loadManifest(
      new URL("./live-publishing.manifest.example.json", import.meta.url)
    );
    const input = cases.find(
      (item) => item.name === "farcaster-images"
    )!.content;
    const image = input.content[0]!.media[0]!;
    const stable = "https://media.delulu.social/leaf.jpg";
    image.url = stable;
    const request = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response(null, { headers: { "content-type": "image/jpeg" } })
      );
    for (const name of [
      "R2_ACCESS_KEY_ID",
      "R2_SECRET_ACCESS_KEY",
      "R2_BUCKET_NAME",
      "R2_ACCOUNT_ID",
    ]) {
      vi.stubEnv(name, "fixture");
    }
    try {
      await resolveMediaUrls(input);
      expect(image.url).toBe(stable);
      expect(request).toHaveBeenCalledTimes(1);
      expect(request).toHaveBeenCalledWith(
        stable,
        expect.objectContaining({ redirect: "manual", credentials: "omit" })
      );
      for (const response of [
        new Response(null, { status: 403 }),
        new Response(null, { headers: { "content-type": "text/html" } }),
      ]) {
        request.mockResolvedValueOnce(response);
        await expect(resolveMediaUrls(input)).rejects.toThrow("Farcaster");
      }
      image.url = stable + "?X-Amz-Signature=example";
      await expect(resolveMediaUrls(input)).rejects.toThrow("Farcaster");
      expect(request).toHaveBeenCalledTimes(3);
    } finally {
      request.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it("requires explicit Spotlight selection and binds the receipt to the approved identity", async () => {
    const { cases } = await loadManifest(
      new URL("./live-publishing.manifest.example.json", import.meta.url)
    );
    const entry = cases.find((item) => item.name === "snapchat-spotlight")!;
    Reflect.deleteProperty(process.env, "DELULU_LIVE_CASES");
    expect(entry).toBeDefined();
    expect(selectedCaseNames()).not.toContain(entry.name);
    expect(() => assertCaseShape(entry, true)).toThrow(
      "Replace example Spotlight"
    );
    const provider = entry.content.providerSettings!;
    const media = entry.content.content[0]!.media[0]!;
    entry.snapchatProfileId = "da8fed52-b710-4510-933b-6240152151a0";
    entry.connectionId = "selected";
    entry.content.socialProviderId = "selected";
    expect(() => assertCaseShape(entry, true)).toThrow("Spotlight connection");
    provider.socialProviderId = "selected";
    expect(() => assertCaseShape(entry, true)).toThrow(
      "Replace example Spotlight"
    );
    media.url = "https://cdn.example.org/clip.mp4";
    expect(() =>
      assertCaseShape({ ...entry, snapchatProfileId: undefined }, true)
    ).toThrow("Spotlight connection");
    for (const duration of [undefined, 4, 301]) {
      media.durationSeconds = duration;
      expect(() => assertCaseShape(entry, true)).toThrow("Spotlight");
    }
    media.durationSeconds = 15;
    assertCaseShape(entry, true);
    expect(verificationProfile(entry)).toBe(entry.snapchatProfileId);
    expect(await contentFingerprint(entry)).not.toBe(
      await contentFingerprint({ ...entry, snapchatProfileId: undefined })
    );
    const receipt = {
      stage: "spotlight_published",
      spotlightId: "clip",
      postId: "post",
      connectionId: "selected",
      profileId: entry.snapchatProfileId,
      locale: "fr_CA",
    };
    const target = {
      receipt,
      postId: "post",
      platformPostId: "clip",
      platformPostUrl: "https://www.snapchat.com/spotlight/clip",
    };
    assertSinglePublicationReceipt(entry, target);
    for (const invalid of [
      { ...target, platformPostId: "changed" },
      { ...target, platformPostUrl: null },
      {
        ...target,
        platformPostUrl: "https://www.snapchat.com/spotlight/other",
      },
      ...[
        { profileId: "11111111-1111-4111-8111-111111111111" },
        { locale: "en_US" },
        { connectionId: "other" },
        { postId: "other" },
      ].map((change) => ({ ...target, receipt: { ...receipt, ...change } })),
    ]) {
      expect(() => assertSinglePublicationReceipt(entry, invalid)).toThrow(
        "Spotlight receipt"
      );
    }
  });

  it("checks Spotlight MP4 type and complete size before inserting jobs", async () => {
    const { cases } = await loadManifest(
      new URL("./live-publishing.manifest.example.json", import.meta.url)
    );
    const entry = cases.find((item) => item.name === "snapchat-spotlight")!;
    const response = (mime: string, size: string) =>
      new Response(null, {
        status: 206,
        headers: {
          "content-type": mime,
          "content-range": "bytes 0-0/" + size,
          "content-length": "1",
        },
      });
    const request = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(response("video/mp4", "293601280"));
    try {
      const run = () => preflightMedia({ cases: [entry] });
      expect((await run()).get(entry.name)).toEqual({
        mimeType: "video/mp4",
        sizeBytes: 293_601_280,
      });
      for (const invalid of [
        response("video/webm", "25"),
        response("video/mp4", "*"),
        response("video/mp4", "293601281"),
      ]) {
        request.mockResolvedValueOnce(invalid);
        await expect(run()).rejects.toThrow("Spotlight");
      }
    } finally {
      request.mockRestore();
    }
  });

  it("preflights photo Story metadata before seeding any live job", async () => {
    const { cases } = await loadManifest(
      new URL("./live-publishing.manifest.example.json", import.meta.url)
    );
    const entry = cases.find((item) => item.name === "facebook-photo-story")!;
    const request = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (url, init) => {
        expect(url).toBe(entry.content.content[0]!.media[0]!.url);
        expect(new Headers(init?.headers).get("range")).toBe("bytes=0-0");
        return new Response(null, {
          status: 206,
          headers: {
            "content-range": "bytes 0-0/10000000",
            "content-type": "image/jpeg",
          },
        });
      });
    try {
      const run = () => preflightMedia({ cases: [entry] });
      expect((await run()).get(entry.name)).toEqual({
        mimeType: "image/jpeg",
        sizeBytes: 10_000_000,
      });
      request.mockResolvedValueOnce(
        new Response(null, {
          status: 206,
          headers: {
            "content-range": "bytes 0-0/10000001",
            "content-type": "image/jpeg",
          },
        })
      );
      await expect(run()).rejects.toThrow("10 MB");
    } finally {
      request.mockRestore();
    }
  });

  it("uses the complete Story size instead of the one-byte response length", () => {
    const read = (status: number, headers: Record<string, string>) =>
      mediaMetadata(
        new Response(null, {
          status,
          headers: { "content-type": "image/png; charset=UTF-8", ...headers },
        })
      );
    expect(read(200, { "content-length": "345" })).toEqual({
      sizeBytes: 345,
      mimeType: "image/png",
    });
    expect(
      read(206, { "content-length": "1", "content-range": "bytes 0-0/12345" })
    ).toEqual({ sizeBytes: 12_345, mimeType: "image/png" });
    expect(read(206, { "content-length": "1" }).sizeBytes).toBe(0);
    expect(read(206, { "content-range": "bytes 0-0/*" }).sizeBytes).toBe(0);
  });

  it("keeps Farcaster opt-in and binds the cast hash to its FID, channel and account", async () => {
    const { cases } = await loadManifest(
      new URL("./live-publishing.manifest.example.json", import.meta.url)
    );
    Reflect.deleteProperty(process.env, "DELULU_LIVE_CASES");
    const examples = cases.filter((entry) => entry.platform === "FARCASTER");
    expect(examples).toHaveLength(3);
    for (const entry of examples) {
      expect(selectedCaseNames()).not.toContain(entry.name);
      expect(() => assertCaseShape(entry, true)).toThrow(
        "Replace example Farcaster"
      );
      expect(() =>
        assertCaseShape({ ...entry, farcasterFid: undefined })
      ).toThrow("Farcaster FID");
      expect(() =>
        assertCaseShape({ ...entry, connectionId: "another" })
      ).toThrow("Farcaster FID");
      const ready = structuredClone(entry);
      const provider = ready.content.providerSettings;
      if (provider?.type !== "FARCASTER") {
        throw new Error("Missing Farcaster settings");
      }
      ready.farcasterFid = "42";
      ready.connectionId = "selected";
      ready.content.socialProviderId = ready.connectionId;
      provider.socialProviderId = ready.connectionId;
      const cast = ready.content.content[0]!;
      if (provider.settings.channelId || cast.media.length) {
        expect(() => assertCaseShape(ready, true)).toThrow(
          "Replace example Farcaster"
        );
      }
      if (provider.settings.channelId) {
        provider.settings.channelId = "garden";
      }
      for (const [index, item] of cast.media.entries()) {
        item.url = "https://assets.invalid/" + index + ".jpg";
      }
      assertCaseShape(ready, true);
      expect(verificationProfile(ready)).toBe("42");
      expect(await contentFingerprint(ready)).not.toBe(
        await contentFingerprint({ ...ready, farcasterFid: "43" })
      );
      const hash = "0x" + "a".repeat(40);
      const receipt = {
        platform: "FARCASTER",
        postId: "post",
        connectionId: "selected",
        profileId: "42",
        remoteId: hash,
        channelId: provider.settings.channelId ?? null,
      };
      const target = {
        receipt,
        postId: "post",
        platformPostId: hash,
        platformPostUrl: "https://farcaster.xyz/~/conversations/" + hash,
      };
      assertSinglePublicationReceipt(ready, target);
      for (const invalid of [
        { ...target, platformPostUrl: null },
        { ...target, platformPostId: "other" },
        ...[
          { channelId: "other" },
          { profileId: "43" },
          { connectionId: "other" },
          { remoteId: "bad" },
        ].map((change) => ({ ...target, receipt: { ...receipt, ...change } })),
      ]) {
        expect(() => assertSinglePublicationReceipt(ready, invalid)).toThrow(
          "Farcaster receipt"
        );
      }
      provider.settings.channelId = provider.settings.channelId
        ? undefined
        : "another";
      expect(() => assertCaseShape(ready, true)).toThrow("Farcaster channel");
    }
  });

  it("requires explicit Bluesky selection, matching DID, connection and format", async () => {
    const { cases } = await loadManifest(
      new URL("./live-publishing.manifest.example.json", import.meta.url)
    );
    Reflect.deleteProperty(process.env, "DELULU_LIVE_CASES");
    const examples = cases.filter((item) => item.platform === "BLUESKY");
    expect(examples).toHaveLength(7);
    for (const entry of examples) {
      expect(selectedCaseNames()).not.toContain(entry.name);
      expect(() => assertCaseShape(entry, true)).toThrow(
        "Replace example Bluesky"
      );
      expect(() =>
        assertCaseShape({ ...entry, blueskyDid: undefined })
      ).toThrow("Bluesky DID");
      expect(() =>
        assertCaseShape({ ...entry, connectionId: "another" })
      ).toThrow("Bluesky DID");
      expect(() =>
        LiveCase.parse({ ...entry, blueskyDid: "fake.example.test" })
      ).toThrow();
      const ready = structuredClone(entry);
      ready.blueskyDid = "did:web:studio.invalid";
      ready.connectionId = "selected";
      ready.content.socialProviderId = ready.connectionId;
      const provider = ready.content.providerSettings;
      if (provider?.type !== "BLUESKY") {
        throw new Error("Missing Bluesky settings");
      }
      provider.socialProviderId = ready.connectionId;
      const { card, reference } = provider.settings;
      if (card || reference || ready.content.content[0]?.media.length) {
        expect(() => assertCaseShape(ready, true)).toThrow(
          "Replace example Bluesky"
        );
      }
      if (card) {
        card.uri = "https://studio.invalid/start";
      }
      if (reference) {
        for (const ref of [reference.post, reference.root]) {
          ref.uri = "at://did:web:studio.invalid/app.bsky.feed.post/source";
          ref.cid = "bafyreia" + "b".repeat(50) + "a";
        }
        expect(() =>
          assertCaseShape({ ...ready, name: "bluesky-text" }, true)
        ).toThrow("settings");
      }
      for (const item of ready.content.content[0]!.media) {
        item.url = item.url?.replace("example.test", "studio.invalid");
      }
      assertCaseShape(LiveCase.parse(ready), true);
      expect(verificationProfile(ready)).toBe(ready.blueskyDid);
      expect(await contentFingerprint(ready)).not.toBe(
        await contentFingerprint({
          ...ready,
          blueskyDid: "did:web:changed.invalid",
        })
      );
    }
  });

  it("checks every Bluesky URI, CID, root permalink and owner before accepting a thread", async () => {
    const { cases } = await loadManifest(
      new URL("./live-publishing.manifest.example.json", import.meta.url)
    );
    const entry = cases.find((item) => item.name === "bluesky-thread")!;
    const did = entry.blueskyDid;
    const owner = {
      postId: "post",
      connectionId: entry.connectionId,
      profileId: did,
      segmentCount: 3,
    };
    const receipts = ["one", "two", "three"].map((key) => ({
      uri: `at://${did}/app.bsky.feed.post/${key}`,
      cid: "bafyrei" + "a".repeat(52),
    }));
    const receipt = { blueskyTarget: owner, blueskyReceipts: receipts };
    const target = {
      receipt,
      postId: "post",
      platformPostId: receipts[0]!.uri,
      platformPostUrl: `https://bsky.app/profile/${did}/post/one`,
    };
    assertBlueskyReceipt(entry, target);
    for (const invalid of [
      { ...target, postId: "other" },
      { ...target, platformPostUrl: "https://example.test/wrong" },
      { ...target, platformPostId: receipts[1]!.uri },
      { ...target, receipt: { ...receipt, blueskyTarget: undefined } },
      {
        ...target,
        receipt: { ...receipt, blueskyReceipts: receipts.slice(0, 2) },
      },
      {
        ...target,
        receipt: {
          ...receipt,
          blueskyReceipts: [receipts[0], receipts[1], receipts[1]],
        },
      },
      {
        ...target,
        receipt: {
          ...receipt,
          blueskyReceipts: [
            receipts[0],
            receipts[1],
            { ...receipts[2], cid: "invalid" },
          ],
        },
      },
    ]) {
      expect(() => assertBlueskyReceipt(entry, invalid)).toThrow(
        "Bluesky receipt"
      );
    }
    entry.content.content[1]!.order = 0;
    expect(() => assertCaseShape(entry)).toThrow("segment order");
  });

  it("keeps Business Profile verification opt-in and limits it to the selected location and topic", async () => {
    const { cases } = await loadManifest(
      new URL("./live-publishing.manifest.example.json", import.meta.url)
    );
    Reflect.deleteProperty(process.env, "DELULU_LIVE_CASES");
    const examples = cases.filter(
      (item) => item.platform === "GOOGLE_BUSINESS"
    );
    expect(examples).toHaveLength(3);
    for (const entry of examples) {
      expect(selectedCaseNames()).not.toContain(entry.name);
      expect(() => assertCaseShape(entry, true)).toThrow(
        "Replace example Business Profile"
      );
      expect(() =>
        assertCaseShape({ ...entry, connectionId: "changed" })
      ).toThrow("matching Business Profile");
      expect(() =>
        assertCaseShape({ ...entry, googleBusinessLocation: undefined })
      ).toThrow("matching Business Profile");
      expect(() =>
        assertCaseShape({ ...entry, googleBusinessAccount: undefined })
      ).toThrow("matching Business Profile");
      expect(() =>
        assertCaseShape({
          ...entry,
          name:
            entry.name === "google_business-event"
              ? "google_business-offer"
              : "google_business-event",
        })
      ).toThrow("topic");
      const ready = structuredClone(entry);
      ready.googleBusinessLocation = "locations/123";
      ready.googleBusinessAccount = "accounts/456";
      ready.connectionId = "selected";
      ready.content.socialProviderId = ready.connectionId;
      const provider = ready.content.providerSettings;
      if (provider?.type !== "GOOGLE_BUSINESS") {
        throw new Error("Missing business settings");
      }
      provider.socialProviderId = ready.connectionId;
      expect(() => assertCaseShape(ready, true)).toThrow(
        "Replace example Business Profile"
      );
      const normalized = LiveCase.parse(
        JSON.parse(
          JSON.stringify(ready)
            .replaceAll("example.test", "studio.invalid")
            .replaceAll("EXAMPLE", "TESTCODE")
        )
      );
      assertCaseShape(normalized, true);
      expect(verificationProfile(normalized)).toBe("locations/123");
      expect(await contentFingerprint(normalized)).not.toBe(
        await contentFingerprint({
          ...normalized,
          googleBusinessAccount: "accounts/789",
        })
      );
    }
  });

  it("stops Business Profile token reads after a manager or location change", async () => {
    const { cases } = await loadManifest(
      new URL("./live-publishing.manifest.example.json", import.meta.url)
    );
    const entry = cases.find((item) => item.name === "google_business-event")!;
    const profile = {
      _id: entry.connectionId,
      socialType: "GOOGLE_BUSINESS" as const,
      accessToken: "test",
      profileId: entry.googleBusinessLocation,
      googleBusinessAccount: entry.googleBusinessAccount,
    };
    const store = destinationVerificationStore(
      entry,
      Layer.succeed(
        ConnectionStore,
        ConnectionStore.of({
          getSocialProviderWithDecryptedTokens: () =>
            Effect.succeed({ ...profile }),
          updateSocialProvider: () => Effect.void,
        })
      )
    );
    const read = () =>
      Effect.runPromise(
        ConnectionStore.pipe(
          Effect.flatMap((service) =>
            service.getSocialProviderWithDecryptedTokens(entry.connectionId)
          ),
          Effect.provide(store)
        )
      );
    expect(await read()).toEqual(profile);
    profile.googleBusinessAccount = "accounts/other";
    expect(await read()).toBeNull();
    profile.googleBusinessAccount = entry.googleBusinessAccount;
    profile.profileId = "locations/other";
    expect(await read()).toBeNull();
  });

  it("requires a bound Google local post resource and the stored link", async () => {
    const { cases } = await loadManifest(
      new URL("./live-publishing.manifest.example.json", import.meta.url)
    );
    const entry = cases.find((item) => item.name === "google_business-event")!;
    const owner = {
      postId: "post",
      connectionId: entry.connectionId,
      topicType: "EVENT",
    };
    const receipt = {
      ...owner,
      profileId: entry.googleBusinessLocation,
      platform: "GOOGLE_BUSINESS",
      remoteId: "accounts/example/locations/example/localPosts/123",
      searchUrl: "https://search.google.com/local/123",
    };
    const target = {
      postId: "post",
      platformPostId: receipt.remoteId,
      platformPostUrl: receipt.searchUrl,
      receipt,
    };
    assertBusinessReceipt(entry, target);
    for (const changed of [
      { ...entry, googleBusinessAccount: "accounts/456" },
      { ...entry, googleBusinessLocation: "locations/123" },
      { ...entry, connectionId: "other" },
    ]) {
      expect(() => assertBusinessReceipt(changed, target)).toThrow(
        "Business Profile receipt"
      );
    }
    for (const invalid of [
      { ...target, postId: "other" },
      { ...target, platformPostUrl: "https://example.test" },
      { ...target, receipt: { ...receipt, topicType: "OFFER" } },
      {
        ...target,
        receipt: {
          googleBusinessPost: receipt.remoteId,
          googleBusinessTarget: owner,
          googleBusinessPolls: 1,
        },
      },
    ]) {
      expect(() => assertBusinessReceipt(entry, invalid)).toThrow(
        "Business Profile receipt"
      );
    }
  });

  it("keeps Pinterest image and video verification opt-in", async () => {
    Reflect.deleteProperty(process.env, "DELULU_LIVE_CASES");
    const { cases } = await loadManifest(
      new URL("./live-publishing.manifest.example.json", import.meta.url)
    );
    const pins = cases.filter((entry) => entry.name.startsWith("pinterest-"));
    expect(pins.map((entry) => entry.name)).toEqual([
      "pinterest-image",
      "pinterest-video",
    ]);
    for (const pin of pins) {
      expect(selectedCaseNames()).not.toContain(pin.name);
      expect(() => assertCaseShape(pin, true)).toThrow("Replace");
      const provider = pin.content.providerSettings;
      if (provider?.type !== "PINTEREST") {
        throw new Error("Missing settings");
      }
      pin.pinterestUsername = "selected";
      pin.connectionId = "connection_selected";
      pin.content.socialProviderId = pin.connectionId;
      provider.socialProviderId = pin.connectionId;
      provider.settings.boardId = "222";
      if (provider.settings.boardSectionId) {
        provider.settings.boardSectionId = "333";
      }
      provider.settings.destinationLink = "https://shop.invalid/vase";
      const media = pin.content.content[0]!.media[0]!;
      media.url = media.url?.replace("example.test", "assets.invalid");
      if (media.thumbnailBucketUrl) {
        expect(() => assertCaseShape(pin, true)).toThrow("Replace");
        media.thumbnailBucketUrl = "https://assets.invalid/cover.jpg";
      }
      assertCaseShape(pin, true);
      expect(verificationProfile(pin)).toBe("selected");
      expect(() =>
        assertCaseShape({ ...pin, connectionId: "other" }, true)
      ).toThrow("matching");
      const hash = await contentFingerprint(pin);
      provider.settings.boardId = "444";
      expect(await contentFingerprint(pin)).not.toEqual(hash);
      provider.settings.boardId = "";
      expect(() => assertCaseShape(pin, true)).toThrow("board");
    }
  });
  it("requires a Pin receipt for this profile, post, connection, board, section and URL", async () => {
    const { cases } = await loadManifest(
      new URL("./live-publishing.manifest.example.json", import.meta.url)
    );
    const entry = cases.find((item) => item.name === "pinterest-video")!;
    const state = {
      stage: "pinterest_published",
      postId: "post",
      connectionId: entry.connectionId,
      profileId: entry.pinterestUsername,
      boardId: "1",
      boardSectionId: "2",
      pinId: "456",
    };
    const target = {
      postId: "post",
      platformPostId: "456",
      platformPostUrl: "https://www.pinterest.com/pin/456/",
    };
    const result = {
      ...target,
      platformId: entry.connectionId,
      postedAt: new Date().toISOString(),
    };
    const receipt = {
      ...state,
      executionOutcome: { status: "PUBLISHED", result },
    };
    assertPinReceipt(entry, { ...target, receipt });
    for (const patch of [
      { postId: "other" },
      { connectionId: "other" },
      { profileId: "different" },
      { profileId: undefined },
      { boardId: "9" },
      { boardSectionId: null },
      { pinId: "123" },
      {
        executionOutcome: {
          status: "PUBLISHED",
          result: { ...result, platformPostId: "123" },
        },
      },
    ]) {
      expect(() =>
        assertPinReceipt(entry, {
          ...target,
          receipt: { ...receipt, ...patch },
        })
      ).toThrow();
    }
    expect(() =>
      assertPinReceipt(entry, {
        ...target,
        receipt,
        platformPostUrl: "https://example.test",
      })
    ).toThrow();
  });
  it("preflights the Pin video cover as an image", async () => {
    const { cases } = await loadManifest(
      new URL("./live-publishing.manifest.example.json", import.meta.url)
    );
    const entry = cases.find((item) => item.name === "pinterest-video")!;
    const request = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(
        async () =>
          new Response(null, { headers: { "content-type": "video/mp4" } })
      );
    try {
      await expect(preflightMedia({ cases: [entry] })).rejects.toThrow(
        "invalid content type"
      );
      expect(request).toHaveBeenCalledTimes(2);
    } finally {
      request.mockRestore();
    }
  });
  it.each([
    "pinterest-video",
    "instagram-mixed-carousel",
    "facebook-video-story",
    "facebook-reel",
    "youtube-private",
  ])("honors processing times and stops on uncertain delivery for %s", async (name) => {
    const { cases } = await loadManifest(
      new URL("./live-publishing.manifest.example.json", import.meta.url)
    );
    const entry = cases.find((item) => item.name === name)!;
    vi.useFakeTimers();
    try {
      const step = vi
        .fn()
        .mockResolvedValueOnce(Date.now() + 10_000)
        .mockResolvedValueOnce(null);
      const pending = runVerificationSteps(entry, step);
      await vi.advanceTimersByTimeAsync(9999);
      expect(step).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      await pending;
      expect(step).toHaveBeenCalledTimes(2);
      const late = vi.fn().mockResolvedValue(Date.now() + 360_000);
      await expect(runVerificationSteps(entry, late)).rejects.toThrow(
        "incomplete"
      );
      expect(late).toHaveBeenCalledTimes(1);
      const failed = vi.fn().mockRejectedValue(new Error("uncertain"));
      await expect(runVerificationSteps(entry, failed)).rejects.toThrow(
        "uncertain"
      );
      expect(failed).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("pins the X profile and keeps GIF, poll, quote, reply and Article cases opt-in", async () => {
    Reflect.deleteProperty(process.env, "DELULU_LIVE_CASES");
    const { cases } = await loadManifest(
      new URL("./live-publishing.manifest.example.json", import.meta.url)
    );
    const examples = cases.filter((entry) => entry.platform === "TWITTER");
    expect(examples).toHaveLength(10);
    for (const entry of examples) {
      expect(() => assertCaseShape(entry, true)).toThrow("Replace");
      expect(verificationProfile(entry)).toBe("1");
      expect(() =>
        assertCaseShape({ ...entry, connectionId: "wrong" })
      ).toThrow("X profile");
      const ready = structuredClone(entry);
      ready.twitterProfileId = "456";
      ready.connectionId = "account";
      ready.content.socialProviderId = "account";
      const provider = ready.content.providerSettings;
      if (provider?.type !== "TWITTER") {
        throw new Error("Missing X settings");
      }
      provider.socialProviderId = "account";
      if (provider.settings.replyToTweetId) {
        expect(() => assertCaseShape(ready, true)).toThrow("Replace");
        provider.settings.replyToTweetId = "987";
      }
      if (provider.settings.quoteTweetId) {
        expect(() => assertCaseShape(ready, true)).toThrow("Replace");
        provider.settings.quoteTweetId = "789";
      }
      for (const segment of ready.content.content) {
        for (const media of segment.media) {
          media.url = media.url?.replace("example.test", "launch.invalid");
        }
      }
      assertCaseShape(ready, true);
      expect(verificationProfile(ready)).toBe("456");
      expect(await contentFingerprint(ready)).not.toEqual(
        await contentFingerprint({ ...ready, twitterProfileId: "789" })
      );
      if (
        [
          "twitter-poll",
          "twitter-quote",
          "twitter-reply",
          "twitter-article",
          "twitter-gif",
        ].includes(entry.name)
      ) {
        expect(selectedCaseNames()).not.toContain(entry.name);
        expect(() =>
          assertCaseShape({ ...ready, name: "twitter-single-text" })
        ).toThrow();
      }
    }
  });

  it("allows a long X Article while enforcing ordinary post limits and segment order", async () => {
    const { cases } = await loadManifest(
      new URL("./live-publishing.manifest.example.json", import.meta.url)
    );
    const article = cases.find((entry) => entry.name === "twitter-article")!;
    const thread = cases.find((entry) => entry.name === "twitter-thread")!;
    const body = "An article paragraph. ".repeat(40);
    article.content.content[0]!.text = body;
    assertCaseShape(article);
    thread.content.content[0]!.text = body;
    expect(() => assertCaseShape(thread)).toThrow("character limit");
    thread.content.content[0]!.order = 1;
    expect(() => assertCaseShape(thread)).toThrow("segment order");
  });

  it("rejects a GIF with a misleading media type before creating a job", async () => {
    const { cases } = await loadManifest(
      new URL("./live-publishing.manifest.example.json", import.meta.url)
    );
    const entry = cases.find((item) => item.name === "twitter-gif")!;
    const response = (type: string) =>
      new Response(null, {
        headers: { "content-type": type, "content-length": "412" },
      });
    const request = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(response("image/jpeg"))
      .mockResolvedValueOnce(response("image/gif"));
    try {
      const run = () => preflightMedia({ cases: [entry] });
      await expect(run()).rejects.toThrow("GIF");
      await run();
      expect(mimeType(entry.content.content[0]!.media[0]!.url!, "IMAGE")).toBe(
        "image/gif"
      );
      const still = cases.find((item) => item.name === "twitter-single-image")!;
      request.mockResolvedValueOnce(response("image/gif"));
      await expect(preflightMedia({ cases: [still] })).rejects.toThrow("GIF");
    } finally {
      request.mockRestore();
    }
  });

  it("keeps all five Threads formats opt-in and bound to one profile", async () => {
    Reflect.deleteProperty(process.env, "DELULU_LIVE_CASES");
    expect(
      selectedCaseNames().some((name) => name.startsWith("threads-"))
    ).toBe(false);
    const { cases } = await loadManifest(
      new URL("./live-publishing.manifest.example.json", import.meta.url)
    );
    const examples = cases.filter((entry) => entry.platform === "THREADS");
    expect(examples).toHaveLength(5);
    for (const entry of examples) {
      expect(() => assertCaseShape(entry, true)).toThrow("Replace");
      expect(() =>
        assertCaseShape({ ...entry, threadsProfileId: undefined })
      ).toThrow("Threads");
      expect(() =>
        assertCaseShape({ ...entry, connectionId: "other" })
      ).toThrow("Threads");
      const ready = structuredClone(entry);
      ready.threadsProfileId = "456";
      ready.connectionId = "account";
      ready.content.socialProviderId = "account";
      const provider = ready.content.providerSettings;
      if (provider?.type !== "THREADS") {
        throw new Error("Missing Threads settings");
      }
      provider.socialProviderId = "account";
      expect(verificationProfile(ready)).toBe("456");
      expect(() => assertCaseShape(ready, true)).toThrow("Replace");
      if (provider.settings.previewLink) {
        provider.settings.previewLink = "https://launch.invalid/news";
      }
      for (const segment of ready.content.content) {
        for (const item of segment.media) {
          item.url = item.url?.replace("example.test", "launch.invalid");
        }
      }
      assertCaseShape(ready, true);
      expect(await contentFingerprint(ready)).not.toEqual(
        await contentFingerprint({ ...ready, threadsProfileId: "789" })
      );
    }
  });

  it("requires X segment and Article receipts for the selected account and root", async () => {
    const { cases } = await loadManifest(
      new URL("./live-publishing.manifest.example.json", import.meta.url)
    );
    for (const name of ["twitter-thread", "twitter-article"]) {
      const entry = cases.find((item) => item.name === name)!;
      const owner = {
        postId: "post",
        connectionId: entry.connectionId,
        profileId: entry.twitterProfileId,
      };
      const bound = (profileId: string | undefined) =>
        name === "twitter-article"
          ? {
              articleTarget: { ...owner, profileId },
              articleId: "456",
              articlePostId: "123",
            }
          : {
              threadTarget: {
                ...owner,
                profileId,
                platform: "TWITTER",
                segmentCount: 2,
              },
              publishedSegmentIds: ["123", "234"],
            };
      const check = (
        receipt: unknown,
        platformPostId = "123",
        platformPostUrl = "https://x.com/studio/status/123"
      ) =>
        assertSequenceReceipt(entry, {
          platformPostUrl,
          postId: "post",
          platformPostId,
          receipt,
        });
      const valid = bound(owner.profileId);
      check(valid);
      expect(() => check(bound("456"))).toThrow("X publication");
      expect(() => check(valid, "789")).toThrow("X publication");
      expect(() =>
        check(valid, "123", "https://x.com/studio/status/345")
      ).toThrow("X publication");
      expect(() =>
        check(valid, "123", "https://example.test/studio/status/123")
      ).toThrow("X publication");
      if (name === "twitter-article") {
        expect(() => check({ articleId: "456", articlePostId: "123" })).toThrow(
          "X publication"
        );
      } else {
        expect(() =>
          check({ ...valid, publishedSegmentIds: ["123", "123"] })
        ).toThrow("X publication");
        expect(() => check({ ...valid, publishedSegmentIds: ["123"] })).toThrow(
          "X publication"
        );
      }
    }
  });

  it("checks the full ordered Threads sequence and its saved root even without a permalink", async () => {
    const { cases } = await loadManifest(
      new URL("./live-publishing.manifest.example.json", import.meta.url)
    );
    const entry = cases.find((item) => item.name === "threads-sequence")!;
    const owner = {
      platform: "THREADS",
      postId: "post",
      connectionId: entry.connectionId,
      profileId: entry.threadsProfileId,
      segmentCount: 3,
    };
    const progress = {
      threadTarget: owner,
      publishedSegmentIds: ["123", "234", "345"],
    };
    const result = {
      postId: "post",
      platformId: entry.connectionId,
      platformPostId: "123",
      platformPostUrl: "",
      postedAt: "2026-12-12T00:00:00Z",
    };
    const check = (receipt: unknown) =>
      assertSequenceReceipt(entry, {
        receipt,
        postId: "post",
        platformPostId: "123",
      });
    expect(requiresPublicUrl(entry)).toBe(false);
    check(progress);
    check({ ...progress, executionOutcome: { status: "PUBLISHED", result } });
    for (const invalid of [
      { ...progress, threadTarget: undefined },
      { ...progress, threadTarget: { ...owner, profileId: "456" } },
      { ...progress, publishedSegmentIds: ["123", "234"] },
      { ...progress, publishedSegmentIds: ["234", "123", "345"] },
      { ...progress, publishedSegmentIds: ["123", "234", "234"] },
      {
        ...progress,
        executionOutcome: {
          status: "PUBLISHED",
          result: { ...result, platformPostId: "567" },
        },
      },
    ]) {
      expect(() => check(invalid)).toThrow("Threads segment receipts");
    }
    entry.content.content[2]!.order = 0;
    expect(() => assertCaseShape(entry)).toThrow("zero-based order");
    entry.content.content[2]!.order = 2;
    entry.content.content[2]!.text = "a".repeat(501);
    expect(() => assertCaseShape(entry)).toThrow("Post 3");
  });

  it("pins public writes to the selected Page while retaining accepted receipts", async () => {
    const saved: string[] = [];
    const persist = profileProgress("123", async (_, guard) => {
      saved.push(guard?.beforePublishTo ?? "receipt");
    });
    await expect(persist({}, { beforePublishTo: "456" })).rejects.toThrow(
      "profile changed"
    );
    await persist({}, { beforePublishTo: "123" });
    await persist({ remoteId: "789" });
    expect(saved).toEqual(["123", "receipt"]);
  });

  it("keeps Page cases opt-in and checks Page identity, privacy, format and destination", async () => {
    Reflect.deleteProperty(process.env, "DELULU_LIVE_CASES");
    expect(
      selectedCaseNames().some((name) => name.startsWith("facebook-"))
    ).toBe(false);
    const { cases } = await loadManifest(
      new URL("./live-publishing.manifest.example.json", import.meta.url)
    );
    const pages = cases.filter((item) => item.platform === "FACEBOOK");
    expect(pages).toHaveLength(7);
    for (const entry of pages) {
      process.env.DELULU_LIVE_CASES = entry.name;
      expect(selectedCaseNames()).toEqual([entry.name]);
      const provider = entry.content.providerSettings;
      if (provider?.type !== "FACEBOOK") {
        throw new Error("Missing Page settings");
      }
      const check = () => assertCaseShape(entry, true);
      expect(check).toThrow("Replace");
      entry.pageId = "246";
      entry.connectionId = "connection_selected";
      provider.socialProviderId = entry.connectionId;
      expect(check).toThrow("matching connection");
      entry.content.socialProviderId = entry.connectionId;
      if (entry.name !== "facebook-text") {
        expect(check).toThrow("Replace");
      }
      for (const media of entry.content.content[0]!.media) {
        media.url = media.url?.replace("media.example.test", "owned.test");
      }
      if (provider.settings.destinationLink) {
        provider.settings.destinationLink = "https://owned.test/page";
      }
      expect(check).not.toThrow();
      if (entry.name === "facebook-photo" || entry.name === "facebook-album") {
        const image = entry.content.content[0]!.media.at(-1)!;
        const description = image.altText;
        expect(description?.trim()).toBeTruthy();
        image.altText = " ";
        expect(check).toThrow("alt text");
        image.altText = description;
      }
      provider.settings.privacy = "ONLY_ME";
      expect(check).toThrow();
      provider.settings.privacy = "PUBLIC";
      provider.settings.shareToStory = !provider.settings.shareToStory;
      expect(check).toThrow();
    }
  });
  it("checks the selected creator as well as the current worker lease before writing", async () => {
    const checked: string[] = [];
    const active = profileAccess("selected", async (id) => {
      checked.push(id);
      return checked.length === 1;
    });
    expect(await active("other")).toBe(false);
    expect(await active("selected")).toBe(true);
    expect(await active("selected")).toBe(false);
    expect(await profileAccess("selected", undefined)("selected")).toBe(false);
    expect(checked).toEqual(["selected", "selected"]);
  });

  it.each([
    "tiktok-video",
    "tiktok-photo-carousel",
  ] as const)("pins %s to a private creator and its completed receipt", async (name) => {
    const { cases } = await loadManifest(
      new URL("./live-publishing.manifest.example.json", import.meta.url)
    );
    const entry = cases.find((item) => item.name === name)!;
    const provider = entry.content.providerSettings;
    if (provider?.type !== "TIKTOK") {
      throw new Error("Missing TikTok fixture");
    }
    const disclosure = provider.settings.promotionContent;
    provider.settings.promotionContent = "PAID";
    expect(() => assertCaseShape(entry)).toThrow("Paid partnerships");
    provider.settings.promotionContent = disclosure;
    if (name === "tiktok-photo-carousel") {
      const segment = entry.content.content[0]!;
      const title = segment.title;
      segment.title = "x".repeat(91);
      expect(() => assertCaseShape(entry)).toThrow("90");
      segment.title = title;
    }
    const original = provider.settings.privacy;
    provider.settings.privacy = "PUBLIC_TO_EVERYONE";
    expect(() => assertCaseShape(entry)).toThrow("SELF_ONLY");
    provider.settings.privacy = original;
    expect(() => assertCaseShape(entry, true)).toThrow("Replace example");
    entry.connectionId = "connection_selected";
    entry.tiktokOpenId = "selected_creator";
    expect(() => assertCaseShape(entry)).toThrow("connection");
    provider.socialProviderId = entry.connectionId;
    entry.content.socialProviderId = entry.connectionId;
    for (const media of entry.content.content[0]!.media) {
      media.url = "https://owned.test/" + media.mediaType.toLowerCase();
    }
    expect(() => assertCaseShape(entry, true)).not.toThrow();
    expect(verificationProfile(entry)).toBe("selected_creator");
    expect(() =>
      assertCaseShape({ ...entry, tiktokOpenId: undefined })
    ).toThrow("creator");
    const bound = {
      postId: "post",
      connectionId: entry.connectionId,
      profileId: entry.tiktokOpenId,
      privacy: "SELF_ONLY",
    };
    const receipt = {
      tiktokTarget: bound,
      tiktokPublishId: "operation",
      tiktokStatus: "PUBLISH_COMPLETE",
    };
    const target = {
      postId: "post",
      platformPostId: "operation",
      platformPostUrl: "",
      receipt,
    };
    expect(() => assertTikTokReceipt(entry, target)).not.toThrow();
    const result = {
      postId: target.postId,
      platformId: entry.connectionId,
      platformPostId: target.platformPostId,
      platformPostUrl: "",
      postedAt: "2026-01-01T00:00:00Z",
    };
    expect(() =>
      assertTikTokReceipt(entry, {
        ...target,
        receipt: {
          ...receipt,
          executionOutcome: { status: "PUBLISHED", result },
        },
      })
    ).not.toThrow();
    expect(() =>
      assertPrivateTikTok(entry, {
        ...provider,
        settings: { ...provider.settings, privacy: "PUBLIC_TO_EVERYONE" },
      })
    ).toThrow("SELF_ONLY");
    for (const change of [
      {
        executionOutcome: {
          status: "PUBLISHED",
          result: { ...result, platformId: "other" },
        },
      },
      {
        executionOutcome: {
          status: "PUBLISHED",
          result: { ...result, platformPostId: "other" },
        },
      },
      { tiktokPublicPostId: "42" },
      { tiktokTarget: undefined },
      { tiktokTarget: { ...bound, postId: "other" } },
      { tiktokTarget: { ...bound, connectionId: "other" } },
      { tiktokTarget: { ...bound, profileId: "other" } },
      { tiktokTarget: { ...bound, privacy: "PUBLIC_TO_EVERYONE" } },
      { tiktokStatus: "SEND_TO_USER_INBOX" },
      { tiktokStatus: "INITIATED" },
      { tiktokStatus: "FAILED" },
      { tiktokPublishId: "other" },
    ]) {
      expect(() =>
        assertTikTokReceipt(entry, {
          ...target,
          receipt: { ...receipt, ...change },
        })
      ).toThrow("TikTok receipt");
    }
  });

  it("requires a private YouTube video with a title and optional secure thumbnail", async () => {
    Reflect.deleteProperty(process.env, "DELULU_LIVE_CASES");
    expect(selectedCaseNames()).not.toContain("youtube-private");
    process.env.DELULU_LIVE_CASES = "youtube-private";
    expect(selectedCaseNames()).toEqual(["youtube-private"]);
    const { cases } = await loadManifest(
      new URL("./live-publishing.manifest.example.json", import.meta.url)
    );
    const entry = cases.find((item) => item.name === "youtube-private");
    const provider = entry?.content.providerSettings;
    const segment = entry?.content.content[0];
    const media = segment?.media[0];
    if (!(entry && segment && media) || provider?.type !== "YOUTUBE") {
      throw new Error("Missing YouTube fixture");
    }
    const check = () => assertCaseShape(entry, true);
    const exampleChannel = entry.youtubeChannelId;
    entry.youtubeChannelId = "UCselected";
    expect(verificationProfile(entry)).toBe("UCselected");
    expect(check).toThrow("Replace");
    media.url = "https://owned.test/movie.mp4";
    expect(check).toThrow("Replace");
    media.thumbnailBucketUrl = "http://owned.test/cover.jpg";
    expect(check).toThrow();
    media.thumbnailBucketUrl = "https://owned.test/cover.jpg";
    expect(() =>
      assertCaseShape({ ...entry, youtubeChannelId: exampleChannel }, true)
    ).toThrow("Replace");
    expect(() =>
      assertPrivateYouTube(entry, {
        ...provider,
        settings: { ...provider.settings, privacy: "PUBLIC" },
      })
    ).toThrow("private");
    expect(() =>
      assertPrivateYouTube(entry, { ...provider, socialProviderId: "other" })
    ).toThrow("matching");
    expect(check).not.toThrow();
    expect(() =>
      assertCaseShape({ ...entry, youtubeChannelId: undefined })
    ).toThrow("YouTube");
    expect(() => assertCaseShape({ ...entry, connectionId: "other" })).toThrow(
      "YouTube"
    );
    const youtubeBinding = {
      channelId: "UCselected",
      connectionId: entry.connectionId,
      postId: "post",
    };
    const target = {
      postId: "post",
      platformPostId: "video1",
      platformPostUrl: "https://www.youtube.com/watch?v=video1",
      receipt: {
        youtubeBinding,
        youtubeVideoId: "video1",
        youtubeThumbnailComplete: true,
      },
    };
    assertMediaReceipt(entry, target);
    for (const receipt of [
      { youtubeVideoId: "video1" },
      { youtubeVideoId: "video1", youtubeBinding },
      { ...target.receipt, youtubeThumbnailError: "denied" },
      { ...target.receipt, youtubeVideoId: "other" },
      {
        ...target.receipt,
        youtubeBinding: { ...youtubeBinding, channelId: "other" },
      },
    ]) {
      expect(() => assertMediaReceipt(entry, { ...target, receipt })).toThrow(
        "YouTube receipt"
      );
    }
    expect(() =>
      assertMediaReceipt(entry, {
        ...target,
        platformPostUrl: "https://example.test/other",
      })
    ).toThrow("YouTube receipt");
    media.thumbnailBucketUrl = undefined;
    assertMediaReceipt(entry, {
      ...target,
      receipt: { youtubeBinding, youtubeVideoId: "video1" },
    });
    expect(check).not.toThrow();
    provider.settings.privacy = "PUBLIC";
    expect(check).toThrow();
    provider.settings.privacy = "UNLISTED";
    expect(check).toThrow();
    provider.settings.privacy = "PRIVATE";
    media.mediaType = "IMAGE";
    expect(check).toThrow();
    media.mediaType = "VIDEO";
    segment.title = " ";
    expect(check).toThrow();
  });
  it("keeps Stories and mixed carousels opt-in", () => {
    Reflect.deleteProperty(process.env, "DELULU_LIVE_CASES");
    expect(selectedCaseNames()).toEqual(DEFAULT_CASES);
  });

  it("pins every Instagram format to the intended account and published media", async () => {
    const { cases } = await loadManifest(
      new URL("./live-publishing.manifest.example.json", import.meta.url)
    );
    const formats = cases.filter((item) => item.platform === "INSTAGRAM");
    expect(formats).toHaveLength(7);
    for (const entry of formats) {
      expect(() => assertCaseShape(entry, true)).toThrow("Replace");
      entry.instagramProfileId = "456";
      expect(verificationProfile(entry)).toBe("456");
      assertCaseShape(entry, true);
      expect(() =>
        assertCaseShape({ ...entry, instagramProfileId: undefined })
      ).toThrow("Instagram");
      expect(() =>
        assertCaseShape({ ...entry, connectionId: "other" })
      ).toThrow("Instagram");
      const receipt = {
        stage: "instagram_published",
        profileId: "456",
        postId: "post",
        connectionId: entry.connectionId,
        mediaId: "789",
      };
      const target = { postId: "post", platformPostId: "789", receipt };
      assertMediaReceipt(entry, target);
      const executionOutcome = {
        status: "PUBLISHED",
        result: {
          postId: target.postId,
          platformId: entry.connectionId,
          platformPostId: target.platformPostId,
          platformPostUrl: "https://www.instagram.com/p/code/",
          postedAt: new Date(),
        },
      };
      const completed = {
        ...target,
        platformPostUrl: executionOutcome.result.platformPostUrl,
        receipt: { ...receipt, executionOutcome },
      };
      assertMediaReceipt(entry, completed);
      expect(() =>
        assertMediaReceipt(entry, {
          ...completed,
          platformPostUrl: "other",
        })
      ).toThrow("Instagram receipt");
      expect(() =>
        assertMediaReceipt(entry, {
          ...completed,
          receipt: { executionOutcome },
        })
      ).toThrow("Instagram receipt");
      for (const change of [
        { profileId: "123" },
        { connectionId: "other" },
        { postId: "other" },
        { mediaId: "other" },
        { stage: "instagram_processing" },
      ]) {
        expect(() =>
          assertMediaReceipt(entry, {
            ...target,
            receipt: { ...receipt, ...change },
          })
        ).toThrow("Instagram receipt");
      }
    }
  });

  it("prevents ordinary Reel verification from publishing a Story or Trial Reel", async () => {
    const { cases } = await loadManifest(
      new URL("./live-publishing.manifest.example.json", import.meta.url)
    );
    const reel = cases.find((item) => item.name === "instagram-reel")!;
    const story = cases.find((item) => item.name === "instagram-story")!;
    const provider = story.content.providerSettings;
    if (provider?.type !== "INSTAGRAM") {
      throw new Error("Missing Story");
    }
    reel.content.providerSettings = provider;
    expect(() => assertCaseShape(reel)).toThrow("Instagram settings");
    provider.settings.shareToStory = false;
    provider.settings.trialReels = true;
    expect(() => assertCaseShape(reel)).toThrow("Instagram settings");
  });
  it("requires explicit selection of a manual Trial Reel without feed sharing", async () => {
    Reflect.deleteProperty(process.env, "DELULU_LIVE_CASES");
    expect(selectedCaseNames()).not.toContain("instagram-trial-reel");
    process.env.DELULU_LIVE_CASES = "instagram-trial-reel";
    expect(selectedCaseNames()).toEqual(["instagram-trial-reel"]);
    const { cases } = await loadManifest(
      new URL("./live-publishing.manifest.example.json", import.meta.url)
    );
    const trial = cases.find((item) => item.name === "instagram-trial-reel")!;
    const provider = trial.content.providerSettings;
    if (provider?.type !== "INSTAGRAM") {
      throw new Error("Missing Trial Reel");
    }
    const check = () => assertCaseShape(trial);
    expect(check).not.toThrow();
    provider.settings.trialReels = false;
    expect(check).toThrow();
    provider.settings.trialReels = true;
    provider.settings.shareToFeed = true;
    expect(check).toThrow();
    provider.settings.shareToFeed = false;
    provider.settings.graduationStrategy = "SS_PERFORMANCE";
    expect(check).toThrow();
  });
  it("selects Stories without adding a feed post", () => {
    process.env.DELULU_LIVE_CASES = "instagram-story";
    expect(selectedCaseNames()).toEqual(["instagram-story"]);
  });
  it("requires a LinkedIn author and connection for every format", async () => {
    const { cases } = await loadManifest(
      new URL("./live-publishing.manifest.example.json", import.meta.url)
    );
    const formats = cases.filter((item) => item.platform === "LINKEDIN");
    expect(formats).toHaveLength(9);
    for (const entry of formats) {
      expect(() => assertCaseShape(entry, true)).toThrow("Replace the example");
      entry.linkedinProfileId = "person123";
      if (entry.name !== "linkedin-text" && entry.name !== "linkedin-poll") {
        expect(() => assertCaseShape(entry, true)).toThrow(
          "Replace the example"
        );
      }
      expect(verificationProfile(entry)).toBe("person123");
      assertCaseShape(entry);
      expect(() =>
        assertCaseShape({ ...entry, linkedinTargetType: undefined })
      ).toThrow("LinkedIn");
      expect(() =>
        assertCaseShape({ ...entry, connectionId: "other" })
      ).toThrow("LinkedIn");
    }
  });

  it("checks LinkedIn member and Page identity and the saved audience", async () => {
    const { cases } = await loadManifest(
      new URL("./live-publishing.manifest.example.json", import.meta.url)
    );
    const entry = cases.find((item) => item.name === "linkedin-text")!;
    entry.linkedinProfileId = "456";
    const member = { profileId: "456", linkedinTargetType: "member" };
    const page = { ...member, linkedinTargetType: "organization" };
    expect(matchesDestination(entry, member)).toBe(true);
    expect(
      matchesDestination({ ...entry, linkedinProfileId: undefined }, member)
    ).toBe(false);
    expect(matchesDestination(entry, page)).toBe(false);
    const provider = entry.content.providerSettings;
    if (provider?.type !== "LINKEDIN") {
      throw new Error("Expected explicit LinkedIn audience");
    }
    provider.settings.visibility = "CONNECTIONS";
    assertCaseShape(entry, true);
    assertLinkedInDispatch(entry, provider);
    expect(() =>
      assertLinkedInDispatch(entry, {
        ...provider,
        settings: { ...provider.settings, visibility: "PUBLIC" },
      })
    ).toThrow("changed before dispatch");
    const receipt = {
      platform: "LINKEDIN",
      postId: "post",
      connectionId: entry.connectionId,
      profileId: "456",
      organization: false,
      visibility: "CONNECTIONS",
      remoteId: "urn:li:share:123",
    };
    const target = {
      postId: "post",
      platformPostId: receipt.remoteId,
      platformPostUrl: "https://www.linkedin.com/feed/update/urn:li:share:123",
      receipt,
    };
    assertMediaReceipt(entry, target);
    for (const change of [
      { organization: true },
      { visibility: "PUBLIC" },
      { profileId: "another" },
      { remoteId: "urn:li:share:999" },
    ]) {
      expect(() =>
        assertMediaReceipt(entry, {
          ...target,
          receipt: { ...receipt, ...change },
        })
      ).toThrow("LinkedIn receipt");
    }
    entry.linkedinTargetType = "organization";
    expect(matchesDestination(entry, member)).toBe(false);
    expect(matchesDestination(entry, page)).toBe(true);
    expect(() => assertCaseShape(entry, true)).toThrow("Pages");
    provider.settings.visibility = "PUBLIC";
    assertCaseShape(entry, true);
    assertMediaReceipt(entry, {
      ...target,
      receipt: { ...receipt, organization: true, visibility: "PUBLIC" },
    });
    entry.linkedinProfileId = "urn:li:organization:456";
    expect(
      matchesDestination(entry, { profileId: entry.linkedinProfileId })
    ).toBe(true);
    entry.linkedinTargetType = "member";
    expect(() => assertCaseShape(entry, true)).toThrow("LinkedIn");
  });

  it("keeps LinkedIn text opt-in and rejects blank or media submissions", async () => {
    Reflect.deleteProperty(process.env, "DELULU_LIVE_CASES");
    expect(selectedCaseNames()).not.toContain("linkedin-text");
    process.env.DELULU_LIVE_CASES = "linkedin-text";
    expect(selectedCaseNames()).toEqual(["linkedin-text"]);
    const { cases } = await loadManifest(
      new URL("./live-publishing.manifest.example.json", import.meta.url)
    );
    const entry = cases.find((item) => item.name === "linkedin-text")!;
    const segment = entry.content.content[0]!;
    expect(segment.text).toContain("#Release");
    segment.text = "  ";
    expect(() => assertCaseShape(entry)).toThrow("required media shape");
    const image = cases.find((item) => item.name === "linkedin-image")!;
    expect(() => assertCaseShape({ ...image, name: "linkedin-text" })).toThrow(
      "required media shape"
    );
  });
  it.each([
    "linkedin-article",
    "linkedin-poll",
    "linkedin-reshare",
  ] as const)("requires explicit selection and matching settings for %s", async (name) => {
    Reflect.deleteProperty(process.env, "DELULU_LIVE_CASES");
    expect(selectedCaseNames()).not.toContain(name);
    process.env.DELULU_LIVE_CASES = name;
    expect(selectedCaseNames()).toEqual([name]);
    const { cases } = await loadManifest(
      new URL("./live-publishing.manifest.example.json", import.meta.url)
    );
    const entry = cases.find((item) => item.name === name)!;
    entry.linkedinProfileId = "person123";
    const text = cases.find((item) => item.name === "linkedin-text")!;
    expect(() => assertCaseShape({ ...entry, name: "linkedin-text" })).toThrow(
      "selected format"
    );
    expect(() => assertCaseShape({ ...text, name })).toThrow("selected format");
    if (name !== "linkedin-poll") {
      expect(() => assertCaseShape(entry, true)).toThrow("Replace the example");
    }
    const image = cases.find((item) => item.name === "linkedin-image")!;
    entry.content.content[0]!.media = image.content.content[0]!.media;
    if (name === "linkedin-article") {
      expect(() => assertCaseShape(entry)).not.toThrow();
    } else {
      expect(() => assertCaseShape(entry)).toThrow("attachments");
    }
  });
  it("requires explicit selection and a verified replacement for the sample mention", async () => {
    Reflect.deleteProperty(process.env, "DELULU_LIVE_CASES");
    expect(selectedCaseNames()).not.toContain("linkedin-mentions");
    const { cases } = await loadManifest(
      new URL("./live-publishing.manifest.example.json", import.meta.url)
    );
    const entry = cases.find((item) => item.name === "linkedin-mentions")!;
    expect(() => assertCaseShape({ ...entry, name: "linkedin-text" })).toThrow(
      "selected format"
    );
    expect(() => assertCaseShape(entry, true)).toThrow("Replace the example");
    entry.content.content[0]!.text = "Changed";
    expect(() => assertCaseShape(entry)).toThrow("no longer matches");
  });
  it("deduplicates an explicit subset without adding unselected platforms", () => {
    process.env.DELULU_LIVE_CASES = "linkedin-pdf,tiktok-video,linkedin-pdf";
    expect(selectedCaseNames()).toEqual(["linkedin-pdf", "tiktok-video"]);
  });

  it("rejects empty and unknown selections", () => {
    process.env.DELULU_LIVE_CASES = " , ";
    expect(() => selectedCaseNames()).toThrow(
      "DELULU_LIVE_CASES must select at least one case"
    );
    process.env.DELULU_LIVE_CASES = "linkedin-pdf,unknown-case";
    expect(() => selectedCaseNames()).toThrow(
      "Unknown live publishing cases: unknown-case"
    );
  });
});

liveDescribe("explicit production-account publishing matrix", () => {
  it("publishes every required format through the persisted worker workflow", async () => {
    if (
      !(
        process.env.DELULU_LIVE_ENCRYPTION_SECRET ||
        process.env.ENCRYPTION_SECRET
      )
    ) {
      throw new Error(
        "DELULU_LIVE_ENCRYPTION_SECRET or ENCRYPTION_SECRET is required for live publishing"
      );
    }
    const databaseUrl = requiredEnv("DELULU_LIVE_DATABASE_URL");
    const clerkUserId = requiredEnv("DELULU_LIVE_CLERK_USER_ID");
    const runId = requiredEnv("DELULU_LIVE_RUN_ID");
    if (!RUN_ID.test(runId)) {
      throw new Error("DELULU_LIVE_RUN_ID must be a stable unique identifier");
    }
    const manifest = await loadManifest(requiredEnv("DELULU_LIVE_MANIFEST"));
    const selected = selectedCaseNames();
    const cases = manifest.cases.filter((entry) =>
      selected.includes(entry.name)
    );
    const names = cases.map((entry) => entry.name).sort();
    expect(names).toEqual([...selected].sort());
    for (const entry of cases) {
      assertCaseShape(entry, true);
    }

    const Pg = PgClient.layer({
      types: makePostgresTypes(),
      url: Redacted.make(normalizePostgresUrl(databaseUrl)),
      maxConnections: 3,
    });

    const PublishPg = PgClient.layer({
      types: makePostgresTypes(),
      url: Redacted.make(normalizePostgresUrl(databaseUrl)),
      transformQueryNames: EffectString.camelToSnake,
      transformResultNames: EffectString.snakeToCamel,
      transformJson: false,
    });
    const Transport = Layer.succeed(
      JobTransport,
      JobTransport.of({
        prepare: async (intent) => {
          const url = new URL("/internal/jobs", requiredEnv("SCHEDULER_URL"));
          if (url.protocol !== "https:") {
            throw new Error("Scheduler requires HTTPS");
          }
          const response = await fetch(url, {
            method: "POST",
            headers: {
              authorization: `Bearer ${requiredEnv("SCHEDULER_SECRET")}`,
              "content-type": "application/json",
            },
            body: JSON.stringify(intent),
          });
          if (!response.ok) {
            throw new Error(`Scheduler returned ${response.status}`);
          }
        },
      })
    );
    const PublishLayer = Layer.mergeAll(
      EntitlementPolicy.layer.pipe(
        Layer.provide(
          DeploymentConfig.layer({
            mode: "hosted",
            registrationEnabled: true,
            version: "live-test",
            communityApiRatePerMinute: 120,
          })
        )
      ),
      PublishPg,
      Layer.succeed(
        TokenCipher,
        TokenCipher.of(
          makeTokenCipher(
            process.env.DELULU_LIVE_ENCRYPTION_SECRET ||
              requiredEnv("ENCRYPTION_SECRET")
          )
        )
      ),
      JobService.layer.pipe(Layer.provide([PublishPg, Transport]))
    );

    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const connectionIds = [
          ...new Set(cases.map((entry) => entry.connectionId)),
        ];
        const connections = yield* sql<{
          id: string;
          platform: string;
          workspaceId: string;
          memberId: string;
          profileId: string;
          linkedinTargetType: string | null;
          googleBusinessAccount: string | null;
        }>`
          SELECT c.metadata->>'linkedinTargetType' AS "linkedinTargetType", c.metadata->>'googleBusinessAccount' AS "googleBusinessAccount",c.id, c.platform, c.profile_id AS "profileId", c.workspace_id AS "workspaceId",
                 wm.id AS "memberId"
          FROM active_connections c
          JOIN workspaces w ON w.id = c.workspace_id
          JOIN users u ON u.id = w.billing_owner_user_id
          JOIN live_workspace_members wm
            ON wm.workspace_id = w.id AND wm.user_id = u.id AND wm.role = 'owner'
          WHERE c.id IN ${sql.in(connectionIds)}
            AND u.external_id = ${clerkUserId}
            AND w.is_personal = true AND w.deleted_at IS NULL`;
        const allowed = new Map(connections.map((row) => [row.id, row]));

        // Finish authorization and format preflight before creating any records.
        const uploads: LiveCase[] = [];
        for (const entry of cases) {
          const connection = allowed.get(entry.connectionId);
          if (
            !connection ||
            connection.platform !== entry.platform ||
            !matchesDestination(entry, connection)
          ) {
            throw new Error(
              `${entry.name} must reference an explicit matching connection in the user's personal workspace`
            );
          }

          if (entry.platform === "YOUTUBE" || entry.platform === "TIKTOK") {
            const expectedPrivacy =
              entry.platform === "TIKTOK" ? "SELF_ONLY" : "PRIVATE";
            const prior = yield* sql<{
              connection: string;
              privacy: string;
            }>`SELECT t.connection_id AS connection, t.settings #>> '{values,privacy}' AS privacy
                FROM posts p JOIN post_targets t ON t.post_id = p.id
                WHERE p.external_submission_id = ${"live:" + runId + ":" + entry.name}
                  AND p.workspace_id = ${connection.workspaceId}`;
            if (prior.length) {
              if (
                prior.length !== 1 ||
                prior[0]?.connection !== entry.connectionId ||
                prior[0].privacy !== expectedPrivacy
              ) {
                throw new Error(
                  "Run does not identify the selected private video or photo target"
                );
              }
              continue;
            }
          }
          uploads.push(entry);
        }
        const verifiedMedia = yield* Effect.tryPromise(() =>
          preflightMedia({ cases: uploads })
        );
        const work = yield* sql.withTransaction(
          Effect.gen(function* () {
            const seeded: Array<{
              alreadyPublished?: boolean;
              name: string;
              jobId: string;
              targetId: string;
              workspaceId: string;
            }> = [];
            for (const entry of cases) {
              const connection = allowed.get(entry.connectionId);
              if (!connection) {
                throw new Error("Authorized connection disappeared");
              }
              const externalId = `live:${runId}:${entry.name}`;
              const fingerprint = yield* Effect.promise(() =>
                contentFingerprint(entry)
              );
              const existing = yield* sql<{
                fingerprint: string | null;
                superseded: boolean;
                jobId: string;
                targetId: string;
                targetStatus: string;
                privacy: string | null;
                workspaceId: string;
                platformPostId: string | null;
                platformPostUrl: string | null;
              }>`
                SELECT p.creation_fingerprint AS fingerprint, (p.deleted_at IS NOT NULL OR t.superseded_at IS NOT NULL) AS superseded, t.id AS "jobId", t.id AS "targetId", p.workspace_id AS "workspaceId",
                       t.status AS "targetStatus", t.settings #>> '{values,privacy}' AS privacy,
                       t.platform_post_id AS "platformPostId",
                       t.platform_post_url AS "platformPostUrl"
                FROM posts p
                JOIN post_targets t ON t.post_id = p.id
                WHERE p.external_submission_id = ${externalId}
                  AND p.workspace_id = ${connection.workspaceId}
                  AND t.connection_id = ${entry.connectionId}`;
              if (existing[0]) {
                if (
                  existing.length !== 1 ||
                  existing[0].superseded ||
                  existing[0].fingerprint !== fingerprint
                ) {
                  throw new Error(
                    "Run no longer matches the selected profile and content"
                  );
                }
                if (
                  entry.platform === "YOUTUBE" &&
                  existing[0].privacy !== "PRIVATE"
                ) {
                  throw new Error("Expected a private YouTube target");
                }
                if (existing[0].targetStatus === "published") {
                  if (
                    !(
                      existing[0].platformPostId &&
                      (!requiresPublicUrl(entry) ||
                        existing[0].platformPostUrl?.startsWith("https://"))
                    )
                  ) {
                    throw new Error(
                      `${entry.name} has an incomplete persisted result in run ${runId}`
                    );
                  }
                  seeded.push({
                    name: entry.name,
                    ...existing[0],
                    alreadyPublished: true,
                  });
                  continue;
                }
                if (existing[0].targetStatus === "failed") {
                  throw new Error(
                    `${entry.name} previously failed in run ${runId}; inspect it before starting a new run`
                  );
                }
                seeded.push({ name: entry.name, ...existing[0] });
                continue;
              }

              const postId = makeId(PostId);
              const targetId = makeId(PostTargetId);
              const jobId = makeId(JobId);
              const groupId = makeId(PostGroupId);
              const verified = verifiedMedia.get(entry.name);
              const segments = [];
              for (const segment of entry.content.content) {
                const mediaReferences = [];
                for (const media of segment.media) {
                  const mediaId = makeId(MediaId);
                  const url = media.url as string;
                  yield* sql`INSERT INTO media
                    (id, workspace_id, bucket_key, url, media_type, mime_type,
                     size_bytes, duration_seconds, alt_text, thumbnails, status)
                    VALUES (${mediaId}, ${connection.workspaceId},
                      ${media.bucketKey ?? `live/${runId}/${entry.name}/${mediaId}`},
                      ${url}, ${media.mediaType.toLowerCase()},
                      ${verified?.mimeType ?? mimeType(url, media.mediaType)}, ${verified?.sizeBytes ?? 0},
                      ${media.durationSeconds ?? null}, ${media.altText ?? null},
                      ${JSON.stringify(media.thumbnailBucketUrl ? [media.thumbnailBucketUrl] : [])}::jsonb,
                      'ready')`;
                  mediaReferences.push({
                    id: mediaId,
                    altText: media.altText,
                    thumbnailTimestamp: media.thumbnailTimestamp,
                  });
                }
                segments.push({
                  text: segment.text,
                  title: segment.title,
                  tags: segment.tags,
                  media: mediaReferences,
                  delayMinutes: 0,
                });
              }
              const content = {
                groups: [{ id: groupId, isDefault: true, segments }],
              };
              const settings = {
                platform: entry.platform,
                values: {
                  ...(getConnection(entry.platform).settings.defaults as Record<
                    string,
                    unknown
                  >),
                  ...(entry.content.providerSettings?.settings ?? {}),
                },
              };
              yield* sql`INSERT INTO posts
                (id, workspace_id, status, content, created_by_member_id, source,
                 external_submission_id, creation_fingerprint)
                VALUES (${postId}, ${connection.workspaceId}, 'scheduled',
                  ${JSON.stringify(content)}::jsonb, ${connection.memberId}, 'api',
                  ${externalId},${fingerprint})`;
              yield* sql`INSERT INTO post_targets
                (id, post_id, connection_id, group_id, settings, status)
                VALUES (${targetId}, ${postId}, ${entry.connectionId}, ${groupId},
                  ${JSON.stringify(settings)}::jsonb, 'pending')`;
              seeded.push({
                name: entry.name,
                jobId,
                targetId,
                workspaceId: connection.workspaceId,
              });
            }
            return seeded;
          })
        );

        for (const item of work) {
          const entry = cases.find((value) => value.name === item.name);
          if (!entry) {
            throw new Error(`Missing manifest case ${item.name}`);
          }
          if (!item.alreadyPublished) {
            const step = () =>
              publishTarget(
                {
                  id: item.jobId,
                  workspaceId: item.workspaceId,
                  payload: {
                    _tag: "PublishTarget",
                    targetId: item.targetId as PostTargetId,
                  },
                  runAt: Date.now(),
                  maxAttempts: 1,
                },
                PublishLayer,
                async (platform, ctx, store) => {
                  if (
                    platform !== entry.platform ||
                    ctx.socialProviderId !== entry.connectionId
                  ) {
                    throw new Error("Verification target changed");
                  }
                  if (entry.platform === "LINKEDIN") {
                    assertLinkedInDispatch(entry, ctx.content.providerSettings);
                  }
                  if (entry.platform === "YOUTUBE") {
                    assertPrivateYouTube(entry, ctx.content.providerSettings);
                  }
                  if (entry.platform === "TIKTOK") {
                    assertPrivateTikTok(entry, ctx.content.providerSettings);
                  }
                  const selectedProfile = verificationProfile(entry);
                  if (!(selectedProfile && ctx.persistProviderState)) {
                    throw new Error(
                      "Missing verification profile or checkpoint"
                    );
                  }
                  return runPublish(
                    platform,
                    {
                      ...ctx,
                      isPublishActive: profileAccess(
                        selectedProfile,
                        ctx.isPublishActive
                      ),
                      persistProviderState: profileProgress(
                        selectedProfile,
                        ctx.persistProviderState
                      ),
                    },
                    platform === "GOOGLE_BUSINESS" || platform === "LINKEDIN"
                      ? destinationVerificationStore(entry, store)
                      : store
                  );
                }
              );
            yield* Effect.tryPromise(() => runVerificationSteps(entry, step));
          }
          const result = yield* sql<{
            status: string;
            receipt: unknown;
            postId: string;
            platformPostId: string | null;
            platformPostUrl: string | null;
            error: string | null;
          }>`SELECT status,post_id AS "postId",provider_state AS receipt, platform_post_id AS "platformPostId",
                   platform_post_url AS "platformPostUrl", error
              FROM post_targets WHERE id = ${item.targetId}`;
          const target = result[0];
          if (target?.status !== "published") {
            throw new Error(
              `${item.name} failed: ${target?.error ?? "unknown"}`
            );
          }
          expect(target.platformPostId, item.name).toBeTruthy();
          if (entry.platform === "GOOGLE_BUSINESS") {
            assertBusinessReceipt(entry, target);
          }
          if (entry.platform === "BLUESKY") {
            assertBlueskyReceipt(entry, target);
          }
          if (entry.platform === "FARCASTER" || entry.platform === "SNAPCHAT") {
            assertSinglePublicationReceipt(entry, target);
          }
          if (entry.platform === "PINTEREST") {
            assertPinReceipt(entry, target);
          }
          if (entry.platform === "THREADS" || entry.platform === "TWITTER") {
            assertSequenceReceipt(entry, target);
          }
          if (entry.platform === "TIKTOK") {
            assertTikTokReceipt(entry, target);
          }
          if (entry.platform === "INSTAGRAM" || entry.platform === "LINKEDIN") {
            assertMediaReceipt(entry, target);
          }
          if (entry.platform === "FACEBOOK") {
            expect(target.receipt).toMatchObject({
              platform: "FACEBOOK",
              postId: target.postId,
              kind: facebookKind(entry),
              profileId: entry.pageId,
              connectionId: entry.connectionId,
              remoteId: target.platformPostId,
            });
            if (target.platformPostUrl) {
              expect(
                facebookPermalink(
                  target.platformPostUrl,
                  facebookKind(entry) === "story" ? "story" : "post"
                )
              ).toBe(target.platformPostUrl);
            }
          }
          if (entry.platform === "YOUTUBE") {
            assertMediaReceipt(entry, target);
            const profile = yield* makePostgresConnectionStore.pipe(
              Effect.flatMap((store) =>
                store.getSocialProviderWithDecryptedTokens(entry.connectionId)
              ),
              Effect.provide(PublishLayer)
            );
            const refresh = getConnection("YOUTUBE").auth.refreshToken;
            const videoId = target.platformPostId;
            const channelId = profile?.profileId;
            if (
              !(videoId && channelId && refresh && profile?.refreshToken) ||
              profile._id !== entry.connectionId ||
              channelId !== entry.youtubeChannelId ||
              profile.socialType !== "YOUTUBE"
            ) {
              throw new Error("Missing YouTube channel or receipt");
            }
            const token = yield* refresh({
              socialProviderId: entry.connectionId,
              refreshToken: profile.refreshToken,
            });
            yield* Effect.tryPromise(() =>
              verifyPrivateYouTubeVideo(
                token.accessToken,
                channelId,
                videoId,
                entry.content
              )
            );
          }
          if (requiresPublicUrl(entry)) {
            expect(target.platformPostUrl, item.name).toMatch(HTTPS_URL);
          }
        }
      }).pipe(Effect.provide(Pg))
    );
  });
});
