import {
  blueskyCheckpoint,
  blueskyPublication,
  validDid,
} from "./platforms/bluesky/checkpoint";
import {
  reelCheckpoint,
  storyCheckpoint,
} from "./platforms/facebook/checkpoint";
import {
  type GoogleBusinessTargetInput,
  pendingPost,
} from "./platforms/google-business/checkpoint";
import {
  instagramCheckpoint,
  instagramId,
  instagramReceipt,
} from "./platforms/instagram/checkpoint";
import { linkedInUpload } from "./platforms/linkedin/checkpoint";
import {
  confirmedPin,
  type PinterestTargetInput,
  pinterestCheckpoint,
} from "./platforms/pinterest/checkpoint";
import {
  confirmedSpotlight,
  spotlightCheckpoint,
} from "./platforms/snapchat/checkpoint";
import {
  type TikTokTargetInput,
  tikTokCheckpoint,
  tikTokPublication,
} from "./platforms/tiktok/checkpoint";
import { articleCheckpoint } from "./platforms/twitter/article-checkpoint";
import {
  canResumeYouTube,
  confirmedYouTubePublication,
} from "./platforms/youtube/checkpoint";
import {
  facebookExecutionReceipt,
  googlePostLink,
  recoverPublication,
  recoverSocialExecution,
} from "./post-receipt";
import { type ThreadTarget, threadCheckpoint } from "./thread-checkpoint";
import type { PostResult, PublishableSocialType } from "./types";

/** Skip media preparation only for segments already accepted by the provider
 * and bound to this post and account. A TikTok operation still needs polling. */
export function resumableSegmentCount(
  platform: PublishableSocialType,
  state: Record<string, unknown> | undefined,
  target: ThreadTarget & TikTokTargetInput & { format?: unknown }
): number {
  if (!state) {
    return 0;
  }
  if (platform === "TIKTOK" && target.segmentCount === 1) {
    const saved = tikTokCheckpoint(state, target);
    return saved?.tiktokTarget &&
      (saved.tiktokStatus === "INITIATED" ||
        saved.tiktokStatus === "PUBLISH_COMPLETE")
      ? 1
      : 0;
  }
  if (platform === "BLUESKY") {
    const saved = blueskyCheckpoint(state, target);
    return saved?.blueskyTarget &&
      saved.blueskyReceipts.length < saved.blueskyTarget.segmentCount
      ? saved.blueskyReceipts.length
      : 0;
  }
  if (
    (platform !== "THREADS" && platform !== "TWITTER") ||
    (target.format !== undefined &&
      !(platform === "TWITTER" && target.format === "post"))
  ) {
    return 0;
  }
  const saved = threadCheckpoint(platform, state, target);
  return saved?.threadTarget &&
    saved.publishedSegmentIds.length < saved.threadTarget.segmentCount
    ? saved.publishedSegmentIds.length
    : 0;
}

export function canResumePublish(
  platform: PublishableSocialType,
  state: Record<string, unknown> | undefined,
  reason: "expired-lease" | "retryable-error",
  target?: TikTokTargetInput &
    PinterestTargetInput &
    ThreadTarget &
    GoogleBusinessTargetInput & { format?: unknown }
): boolean {
  if (!state) {
    return false;
  }
  if (platform === "TWITTER" && target?.format === "article") {
    const saved = articleCheckpoint(state, target);
    return (
      target.segmentCount === 1 &&
      !!saved?.articleTarget &&
      !saved.articlePostId
    );
  }
  if (
    platform === "THREADS" ||
    platform === "TWITTER" ||
    platform === "BLUESKY"
  ) {
    return !!target && resumableSegmentCount(platform, state, target) > 0;
  }
  if (platform === "FACEBOOK") {
    return Boolean(reelCheckpoint(state) || storyCheckpoint(state));
  }
  if (platform === "GOOGLE_BUSINESS") {
    return Boolean(target && pendingPost(state, target));
  }
  if (platform === "INSTAGRAM") {
    return Boolean(instagramCheckpoint(state));
  }
  if (platform === "LINKEDIN") {
    return Boolean(linkedInUpload(state, target));
  }
  if (platform === "PINTEREST") {
    return (
      target?.segmentCount === 1 && Boolean(pinterestCheckpoint(state, target))
    );
  }
  if (platform === "SNAPCHAT") {
    const ready = spotlightCheckpoint(state);
    return (
      !!ready &&
      target?.segmentCount === 1 &&
      ready.profileId === target.profileId
    );
  }
  if (platform === "YOUTUBE") {
    return canResumeYouTube(state);
  }
  if (platform !== "TIKTOK") {
    return false;
  }
  const checkpoint = tikTokCheckpoint(state, target);
  if (!checkpoint || checkpoint.tiktokStatus === "SEND_TO_USER_INBOX") {
    return false;
  }
  // A reported transient rejection can start over. A crashed retry may
  // already have submitted a new create before saving its replacement ID.
  return (
    checkpoint.tiktokStatus !== "FAILED" ||
    (reason === "retryable-error" && checkpoint.tiktokFailReason === "internal")
  );
}

// Only a complete receipt can bypass the publisher. An accepted segment
// prefix or a public post still awaiting its identity needs separate handling.
export function confirmedPublication(
  platform: string,
  settings: unknown,
  state: Record<string, unknown> | undefined,
  segmentCount: number,
  target?: {
    profileId: unknown;
    username: unknown;
    postId?: unknown;
    connectionId?: unknown;
    terminal?: boolean;
    googleBusinessAccount?: unknown;
    linkedinTargetType?: unknown;
  },
  execution?: PostResult
) {
  if (state && "platform" in state && state.platform !== platform) {
    return;
  }
  const metaState =
    state &&
    (state.platform === "FACEBOOK" ||
      "facebookPageId" in state ||
      state.stage === "facebook_feed_publishing" ||
      (typeof state.stage === "string" &&
        state.stage.startsWith("instagram_")));
  // The worker appends its result to the checkpoint. A bound
  // receipt must still agree with it before either can confirm delivery.
  const pin =
    state &&
    (state.stage === "pinterest_published" || "pinterestTarget" in state);
  const spotlight =
    state &&
    (state.stage === "spotlight_published" ||
      "snapchatAttempt" in state ||
      "snapchatReady" in state);
  if (
    execution &&
    state &&
    (state.platform === "GOOGLE_BUSINESS" ||
      "googleBusinessPost" in state ||
      "googleBusinessTarget" in state)
  ) {
    if (
      platform !== "GOOGLE_BUSINESS" ||
      execution.postId !== target?.postId ||
      execution.platformId !== target?.profileId
    ) {
      return;
    }
  } else if (execution && (pin || spotlight || platform === "SNAPCHAT")) {
    if (
      (pin && platform !== "PINTEREST") ||
      (spotlight && platform !== "SNAPCHAT") ||
      execution.postId !== target?.postId ||
      execution.platformId !== target?.connectionId ||
      typeof execution.platformPostId !== "string"
    ) {
      return;
    }
  } else if (
    execution &&
    state &&
    ("blueskyTarget" in state ||
      "blueskyReceipts" in state ||
      "blueskyCreating" in state)
  ) {
    if (
      platform !== "BLUESKY" ||
      execution.postId !== target?.postId ||
      execution.platformId !== target?.connectionId
    ) {
      return;
    }
  } else if (
    execution &&
    (platform === "YOUTUBE" ||
      (state &&
        ("youtubeBinding" in state ||
          "youtubeVideoId" in state ||
          "youtubeUploadUrl" in state)))
  ) {
    if (
      platform !== "YOUTUBE" ||
      !target ||
      execution.postId !== target.postId ||
      execution.platformId !== target.connectionId ||
      execution.platformPostId !== state?.youtubeVideoId
    ) {
      return;
    }
  } else if (
    execution &&
    (platform === "FACEBOOK" || platform === "INSTAGRAM" || metaState)
  ) {
    if (
      (platform !== "FACEBOOK" && platform !== "INSTAGRAM") ||
      !target ||
      execution.postId !== target.postId ||
      execution.platformId !== target.connectionId ||
      typeof execution.platformPostId !== "string"
    ) {
      return;
    }
  } else if (
    execution &&
    (platform === "LINKEDIN" ||
      platform === "FARCASTER" ||
      state?.stage === "linkedin_creating" ||
      state?.stage === "linkedin_processing")
  ) {
    if (
      (platform !== "LINKEDIN" && platform !== "FARCASTER") ||
      !target ||
      execution.postId !== target.postId ||
      execution.platformId !== target.connectionId
    ) {
      return;
    }
  } else if (execution) {
    // Older TikTok checkpoints predate account binding but still record
    // terminal handoffs and rejections that cannot confirm a publication.
    const tikTokState =
      state &&
      ("tiktokTarget" in state ||
        "tiktokStatus" in state ||
        "tiktokPublishId" in state);
    if (
      !(
        state &&
        ("publishedSegmentIds" in state ||
          "articleId" in state ||
          "articlePostId" in state ||
          "articleTarget" in state ||
          "publishingArticle" in state ||
          tikTokState ||
          "threadTarget" in state ||
          "creatingSegment" in state)
      )
    ) {
      return execution;
    }
    if (
      (tikTokState
        ? platform !== "TIKTOK"
        : platform !== "TWITTER" && platform !== "THREADS") ||
      execution.postId !== target?.postId ||
      execution.platformId !== target?.connectionId
    ) {
      return;
    }
  }
  if (
    !(state && segmentCount && settings) ||
    typeof settings !== "object" ||
    !("platform" in settings) ||
    settings.platform !== platform ||
    !("values" in settings) ||
    !settings.values ||
    typeof settings.values !== "object" ||
    Array.isArray(settings.values)
  ) {
    return;
  }
  if (platform === "SNAPCHAT" || platform === "PINTEREST") {
    if (segmentCount !== 1) {
      return;
    }
    const { executionOutcome, ...receipt } = state;
    if (executionOutcome && !execution) {
      return;
    }
    const confirm = platform === "SNAPCHAT" ? confirmedSpotlight : confirmedPin;
    return confirm(receipt, settings.values, target, execution?.platformPostId);
  }
  if (
    platform === "GOOGLE_BUSINESS" ||
    platform === "LINKEDIN" ||
    platform === "FARCASTER"
  ) {
    const { executionOutcome, ...receipt } = state;
    if (segmentCount !== 1 || (executionOutcome && !execution)) {
      return;
    }
    if (
      execution &&
      target &&
      platform !== "GOOGLE_BUSINESS" &&
      !("platform" in receipt)
    ) {
      return recoverSocialExecution(
        platform,
        receipt,
        settings.values,
        target,
        execution
      );
    }
    if (
      execution &&
      platform === "GOOGLE_BUSINESS" &&
      "googleBusinessPost" in receipt
    ) {
      // A successful poll can leave the prior checkpoint if saving the
      // final receipt failed but the worker committed its fenced outcome.
      const pending = pendingPost(receipt, {
        ...target,
        segmentCount,
        topicType:
          "topicType" in settings.values
            ? settings.values.topicType
            : undefined,
      });
      if (!pending || pending.googleBusinessPost !== execution.platformPostId) {
        return;
      }
      return {
        platformPostId: pending.googleBusinessPost,
        platformPostUrl: googlePostLink(execution.platformPostUrl),
      };
    }
    const result = recoverPublication(
      platform,
      receipt,
      settings.values,
      target
    );
    if (execution && execution.platformPostId !== result?.platformPostId) {
      return;
    }
    return result;
  }
  if (platform === "INSTAGRAM") {
    // Keep the optional permalink lookup on ordinary resume. Once retries
    // end the bound media ID is enough to confirm the original publication.
    if (segmentCount !== 1 || !target || !(target.terminal || execution)) {
      return;
    }
    const { executionOutcome, ...progress } = state;
    if (executionOutcome && !execution) {
      return;
    }
    // Before Instagram container checkpoints, a worker could persist just
    // the confirmed result. Remove once pre-checkpoint jobs have drained.
    if (
      execution &&
      Object.keys(progress).length === 0 &&
      instagramId.safeParse(execution.platformPostId).success
    ) {
      return execution;
    }
    const saved = instagramReceipt(progress, execution?.platformPostId);
    if (
      saved &&
      saved.profileId === target.profileId &&
      saved.connectionId === target.connectionId &&
      saved.postId === target.postId
    ) {
      return {
        platformPostId: saved.mediaId,
        platformPostUrl: execution?.platformPostUrl ?? "",
      };
    }
    return;
  }
  if (platform === "FACEBOOK" && execution) {
    const { executionOutcome, ...progress } = state;
    const receipt = facebookExecutionReceipt(progress, execution);
    const saved =
      receipt && segmentCount === 1
        ? recoverPublication(platform, receipt, settings.values, target)
        : undefined;
    return saved?.platformPostId === execution.platformPostId
      ? execution
      : undefined;
  }
  if (platform === "FACEBOOK") {
    return segmentCount === 1
      ? recoverPublication(platform, state, settings.values, target)
      : undefined;
  }
  if (platform === "YOUTUBE") {
    if (
      segmentCount !== 1 ||
      typeof target?.profileId !== "string" ||
      typeof target.postId !== "string" ||
      typeof target.connectionId !== "string"
    ) {
      return;
    }
    const { executionOutcome, ...progress } = state;
    if (executionOutcome !== undefined && !execution) {
      return;
    }
    return confirmedYouTubePublication(
      progress,
      {
        channelId: target.profileId,
        postId: target.postId,
        connectionId: target.connectionId,
      },
      target.terminal === true
    );
  }
  if (platform === "TIKTOK") {
    const { executionOutcome, ...progress } = state;
    if (executionOutcome && !execution) {
      return;
    }
    const checkpoint = tikTokCheckpoint(progress, {
      ...target,
      privacy:
        "privacy" in settings.values ? settings.values.privacy : undefined,
    });
    if (
      segmentCount !== 1 ||
      checkpoint?.tiktokStatus !== "PUBLISH_COMPLETE" ||
      !(
        checkpoint.tiktokPublicPostId ||
        ("privacy" in settings.values &&
          settings.values.privacy === "SELF_ONLY")
      )
    ) {
      return;
    }
    const publication = tikTokPublication(
      checkpoint.tiktokPublishId,
      checkpoint.tiktokPublicPostId,
      target?.username
    );
    if (execution && execution.platformPostId !== publication.platformPostId) {
      return;
    }
    return publication;
  }
  if (platform === "BLUESKY") {
    const profileId = target?.profileId;
    if (typeof profileId !== "string" || !validDid.test(profileId)) {
      return;
    }
    const { executionOutcome, ...progress } = state;
    if (executionOutcome && !execution) {
      return;
    }
    const receipts = blueskyCheckpoint(progress, {
      ...target,
      segmentCount,
    })?.blueskyReceipts;
    if (
      !receipts ||
      receipts.length !== segmentCount ||
      (execution && execution.platformPostId !== receipts[0].uri)
    ) {
      return;
    }
    return blueskyPublication(profileId, receipts[0]);
  }
  if (platform !== "THREADS" && platform !== "TWITTER") {
    return;
  }
  const format =
    "format" in settings.values ? settings.values.format : undefined;
  const { executionOutcome, ...progress } = state;
  if (executionOutcome && !execution) {
    return;
  }
  if (platform === "TWITTER" && format === "article") {
    const saved = articleCheckpoint(progress, target);
    if (
      segmentCount !== 1 ||
      !saved?.articlePostId ||
      (execution && saved.articlePostId !== execution.platformPostId)
    ) {
      return;
    }
    return {
      platformPostId: saved.articlePostId,
      platformPostUrl: execution?.platformPostUrl ?? "",
    };
  }
  if (format !== undefined && !(platform === "TWITTER" && format === "post")) {
    return;
  }
  const ids = threadCheckpoint(platform, progress, {
    ...target,
    segmentCount,
  })?.publishedSegmentIds;
  if (
    !ids ||
    ids.length !== segmentCount ||
    (execution && execution.platformPostId !== ids[0])
  ) {
    return;
  }
  return {
    platformPostId: ids[0],
    platformPostUrl: execution?.platformPostUrl ?? "",
  };
}
