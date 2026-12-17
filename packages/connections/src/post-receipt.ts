import { GOOGLE_BUSINESS_TOPIC_TYPES } from "@delulu/core/publishing/google-business";
import {
  isLinkedInPage,
  linkedInAudienceIssue,
  linkedInAudiences,
  linkedInPostUrl,
  linkedInPostUrn,
} from "@delulu/core/publishing/linkedin";
import {
  linkedInCardSchema,
  linkedInMentionsSchema,
  linkedInPollSchema,
} from "@delulu/core/publishing/post";
import { Effect, Schema } from "effect";
import { z } from "zod";
import {
  facebookMediaId,
  pagePostId,
  reelCheckpoint,
  storyCheckpoint,
} from "./platforms/facebook/checkpoint";
import { castHash, castPermalink } from "./platforms/farcaster/cast";
import { LocalPostName } from "./platforms/google-business/checkpoint";
import { linkedInCreate } from "./platforms/linkedin/checkpoint";
import type { PostResult, PublishContext } from "./types";

export const linkedInPostId = z.string().regex(linkedInPostUrn);
const id = z.string().regex(/^\S+$/);
const binding = { postId: id, connectionId: id, profileId: id };
const confirmed = z.discriminatedUnion("platform", [
  z.strictObject({
    ...binding,
    platform: z.literal("FACEBOOK"),
    kind: z.enum(["feed", "story", "reel"]),
    remoteId: id,
  }),
  z.strictObject({
    ...binding,
    platform: z.literal("LINKEDIN"),
    remoteId: linkedInPostId,
    organization: z.boolean(),
    visibility: z.enum(linkedInAudiences),
    disableResharing: z.boolean().optional(),
    card: linkedInCardSchema.optional(),
    poll: linkedInPollSchema.optional(),
    mentions: linkedInMentionsSchema.optional(),
    reshareOf: linkedInPostId.optional(),
  }),
  z.strictObject({
    ...binding,
    platform: z.literal("FARCASTER"),
    remoteId: castHash,
    channelId: z.string().nullable(),
  }),
  z.strictObject({
    ...binding,
    platform: z.literal("GOOGLE_BUSINESS"),
    remoteId: z.string().refine(Schema.is(LocalPostName)),
    topicType: z.enum(GOOGLE_BUSINESS_TOPIC_TYPES),
    searchUrl: z.string(),
  }),
]);
type Receipt = z.infer<typeof confirmed>;

export function googlePostLink(raw: string) {
  const fallback = "https://business.google.com/";
  try {
    const url = new URL(raw);
    return url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.port &&
      (url.hostname === "google.com" || url.hostname.endsWith(".google.com"))
      ? url.href
      : fallback;
  } catch {
    return fallback;
  }
}

function publication(receipt: Receipt) {
  const platformPostId = receipt.remoteId;
  switch (receipt.platform) {
    case "FACEBOOK":
      return {
        platformPostId,
        platformPostUrl:
          receipt.kind === "reel"
            ? `https://www.facebook.com/${receipt.profileId}/videos/${platformPostId}`
            : "",
      };
    case "LINKEDIN":
      return {
        platformPostId,
        platformPostUrl: linkedInPostUrl(platformPostId),
      };
    case "FARCASTER":
      return {
        platformPostId,
        platformPostUrl: castPermalink(platformPostId),
      };
    default:
      return {
        platformPostId,
        platformPostUrl: googlePostLink(receipt.searchUrl),
      };
  }
}

// Called only after the publisher has verified a final provider response.
// If this write fails the worker still has its fenced executionOutcome write.
export function recordPublication(
  ctx: PublishContext,
  receipt: Receipt,
  link?: Effect.Effect<string>
) {
  return Effect.gen(function* () {
    const persist = ctx.persistProviderState;
    const result = publication(receipt);
    if (persist) {
      const state =
        receipt.platform === "GOOGLE_BUSINESS"
          ? { ...receipt, searchUrl: result.platformPostUrl }
          : receipt;
      const saved = yield* Effect.tryPromise(() => persist(state)).pipe(
        Effect.result
      );
      if (saved._tag === "Failure") {
        return result;
      }
    }
    return link ? { ...result, platformPostUrl: yield* link } : result;
  });
}

const feedAttempt = z.strictObject({
  ...binding,
  stage: z.literal("facebook_feed_publishing"),
});

/** Recover a confirmed response when the final Page receipt write failed. */
export function facebookExecutionReceipt(
  state: Record<string, unknown>,
  result: PostResult
) {
  // Older Page feed workers could save only the execution result. Accept a
  // Page-qualified post ID, never guess ownership from a bare numeric ID.
  if (Object.keys(state).length === 0 && result.platformPostId.includes("_")) {
    return {
      platform: "FACEBOOK",
      kind: "feed",
      profileId: result.platformPostId.split("_")[0],
      postId: result.postId,
      connectionId: result.platformId,
      remoteId: result.platformPostId,
    };
  }
  const feed = feedAttempt.safeParse(state).data;
  const reel = reelCheckpoint(state);
  const story = storyCheckpoint(state);
  const profileId = feed?.profileId ?? reel?.pageId ?? story?.pageId;
  if (!profileId) {
    return state;
  }
  if (reel && reel.videoId !== result.platformPostId) {
    return;
  }
  return {
    platform: "FACEBOOK",
    kind: feed ? "feed" : reel ? "reel" : "story",
    profileId,
    connectionId: feed?.connectionId ?? result.platformId,
    postId: feed?.postId ?? result.postId,
    remoteId: result.platformPostId,
  };
}

function matchesLinkedInAudience(
  saved: Pick<
    Extract<Receipt, { platform: "LINKEDIN" }>,
    "profileId" | "organization" | "visibility" | "disableResharing"
  >,
  values: object,
  targetType: unknown
) {
  const page = isLinkedInPage(
    saved.profileId,
    typeof targetType === "string" ? targetType : undefined
  );
  return (
    saved.organization === page &&
    "visibility" in values &&
    saved.visibility === values.visibility &&
    (saved.disableResharing ?? false) ===
      ("disableResharing" in values ? values.disableResharing : false) &&
    !linkedInAudienceIssue(saved.visibility, page)
  );
}

// A failed final receipt write can leave the fenced worker result alone,
// or alongside the intent saved immediately before a LinkedIn video create.
export function recoverSocialExecution(
  platform: "LINKEDIN" | "FARCASTER",
  progress: Record<string, unknown>,
  values: object,
  target: { profileId: unknown; linkedinTargetType?: unknown },
  result: PostResult
) {
  const platformPostId = result.platformPostId;
  const empty = Object.keys(progress).length === 0;
  if (platform === "FARCASTER") {
    if (empty && castHash.safeParse(platformPostId).success) {
      return { platformPostId, platformPostUrl: castPermalink(platformPostId) };
    }
    return;
  }
  if (!linkedInPostId.safeParse(platformPostId).success) {
    return;
  }
  if (!empty) {
    const intent = linkedInCreate.safeParse(progress).data;
    if (
      !intent ||
      intent.postId !== result.postId ||
      intent.connectionId !== result.platformId ||
      intent.profileId !== target.profileId ||
      !matchesLinkedInAudience(intent, values, target.linkedinTargetType) ||
      "card" in values ||
      "poll" in values ||
      "reshareOf" in values
    ) {
      return;
    }
  }
  return { platformPostId, platformPostUrl: linkedInPostUrl(platformPostId) };
}

export function recoverPublication(
  platform: string,
  state: Record<string, unknown>,
  values: object,
  target?: {
    postId?: unknown;
    connectionId?: unknown;
    profileId: unknown;
    googleBusinessAccount?: unknown;
    linkedinTargetType?: unknown;
  }
) {
  const receipt = confirmed.safeParse(state).data;
  if (
    !(receipt && target) ||
    receipt.platform !== platform ||
    receipt.postId !== target.postId ||
    receipt.connectionId !== target.connectionId ||
    receipt.profileId !== target.profileId
  ) {
    return;
  }
  switch (receipt.platform) {
    case "FACEBOOK": {
      const story = "shareToStory" in values ? values.shareToStory : false;
      if (
        !("privacy" in values) ||
        values.privacy !== "PUBLIC" ||
        story !== (receipt.kind === "story") ||
        !pagePostId(receipt.profileId, receipt.remoteId) ||
        (receipt.kind === "reel" && !facebookMediaId.test(receipt.remoteId))
      ) {
        return;
      }
      break;
    }
    case "LINKEDIN": {
      const mentions = linkedInMentionsSchema
        .optional()
        .safeParse("mentions" in values ? values.mentions : undefined);
      if (
        !mentions.success ||
        mentions.data?.length !== receipt.mentions?.length ||
        mentions.data?.some(({ start, name, urn }, index) => {
          const saved = receipt.mentions?.[index];
          return (
            saved?.start !== start || saved.name !== name || saved.urn !== urn
          );
        })
      ) {
        return;
      }
      const poll = linkedInPollSchema
        .optional()
        .safeParse("poll" in values ? values.poll : undefined);
      const card = linkedInCardSchema
        .optional()
        .safeParse("card" in values ? values.card : undefined);
      if (
        ("reshareOf" in values ? values.reshareOf : undefined) !==
          receipt.reshareOf ||
        (receipt.reshareOf &&
          (receipt.poll ||
            receipt.card ||
            receipt.remoteId === receipt.reshareOf)) ||
        !poll.success ||
        (poll.data && receipt.card) ||
        poll.data?.question !== receipt.poll?.question ||
        poll.data?.duration !== receipt.poll?.duration ||
        poll.data?.options.length !== receipt.poll?.options.length ||
        poll.data?.options.some(
          (text, index) => text !== receipt.poll?.options[index]
        ) ||
        !card.success ||
        card.data?.uri !== receipt.card?.uri ||
        card.data?.title !== receipt.card?.title ||
        card.data?.description !== receipt.card?.description
      ) {
        return;
      }
      if (
        !matchesLinkedInAudience(receipt, values, target.linkedinTargetType)
      ) {
        return;
      }
      break;
    }
    case "FARCASTER": {
      const channel = "channelId" in values ? values.channelId : undefined;
      if (channel !== undefined && typeof channel !== "string") {
        return;
      }
      if (receipt.channelId !== (channel?.trim() || null)) {
        return;
      }
      break;
    }
    default: {
      if (
        typeof target.googleBusinessAccount !== "string" ||
        !receipt.remoteId.startsWith(
          `${target.googleBusinessAccount}/${receipt.profileId}/localPosts/`
        ) ||
        !("topicType" in values) ||
        receipt.topicType !== values.topicType
      ) {
        return;
      }
      break;
    }
  }
  return publication(receipt);
}
