import { threadIssue } from "@delulu/connections/catalog";
import {
  blueskyCardIssue,
  blueskyLanguageIssue,
  blueskySequenceIssue,
} from "@delulu/core/publishing/bluesky";
import {
  facebookFeedMediaIssue,
  facebookStoryIssue,
} from "@delulu/core/publishing/facebook";
import { castIssue } from "@delulu/core/publishing/farcaster";
import {
  DEFAULT_GOOGLE_BUSINESS_SETTINGS,
  googleBusinessSubmissionIssues,
} from "@delulu/core/publishing/google-business";
import {
  instagramContentIssue,
  instagramPostIssues,
} from "@delulu/core/publishing/instagram";
import {
  linkedInContentIssue,
  linkedInMediaIssue,
} from "@delulu/core/publishing/linkedin";
import { pinterestContentIssue } from "@delulu/core/publishing/pin-content";
import type {
  FullPostType,
  ProviderSetting,
  SocialProviderType,
  SocialType,
} from "@delulu/core/publishing/post";
import {
  spotlightErrors,
  spotlightLocale,
} from "@delulu/core/publishing/snapchat";
import {
  threadsPreviewIssue,
  threadsSequenceIssue,
  threadsTopicIssue,
} from "@delulu/core/publishing/threads";
import { tikTokSubmissionIssue } from "@delulu/core/publishing/tiktok";
import {
  twitterMediaErrors,
  validateTwitterContent,
} from "@delulu/core/publishing/twitter";
import { youtubeContentIssue } from "@delulu/core/publishing/youtube";
import { contentForAccount } from "@/features/publishing/custom-content";
import {
  PLATFORM_CHARACTER_LIMITS,
  PLATFORM_MEDIA_RULES,
} from "@/features/publishing/platform-rules";

export interface PublishIssue {
  /** Stable key for rendering. */
  id: string;
  socialType?: SocialType;
  message: string;
}

type Segment = FullPostType["content"][number];

function mediaIssue(socialType: SocialType, segments: Segment[]) {
  const rules = PLATFORM_MEDIA_RULES[socialType];
  if (socialType === "TWITTER") {
    for (const [index, segment] of segments.entries()) {
      const [issue] = twitterMediaErrors(segment.media);
      if (issue) {
        return `Post ${index + 1}: ${issue}`;
      }
    }
    return null;
  }
  const media = segments.flatMap((segment) => segment.media);
  if (socialType === "FACEBOOK") {
    return facebookFeedMediaIssue(media.map((item) => item.mediaType)) ?? null;
  }
  const hasVideo = media.some((item) => item.mediaType === "VIDEO");
  const hasImage = media.some((item) => item.mediaType === "IMAGE");
  if (rules.requiresVideo && !hasVideo) {
    return "Add a video";
  }
  if (rules.requiresImage && !hasImage) {
    return "Add an image";
  }
  if (rules.requiresEither && !(hasVideo || hasImage)) {
    return "Add a video or images";
  }
  return null;
}

/**
 * Lists what still blocks each selected account from publishing, so the
 * composer can explain problems before the API rejects the post. Advisory
 * only: the server stays the source of truth for publish validation.
 */
export function getPublishIssues(
  selected: SocialProviderType[],
  post: Pick<FullPostType, "content" | "alternativeContent">,
  settings: Record<string, ProviderSetting> = {}
): PublishIssue[] {
  if (selected.length === 0) {
    return [{ id: "channels", message: "Choose at least one channel" }];
  }

  const issues: PublishIssue[] = [];
  for (const provider of selected) {
    const segments = contentForAccount(post, provider.socialId);
    const { socialType, socialId, name } = provider;
    const push = (kind: string, message: string) =>
      issues.push({
        id: `${socialId}:${kind}`,
        socialType,
        message: `${name}: ${message}`,
      });

    const thread = threadIssue(socialType, segments.length);
    if (thread) {
      push("thread", thread);
    }

    if (socialType === "FARCASTER") {
      const cast = segments[0];
      const issue = castIssue(cast?.text ?? "", cast?.media ?? []);
      if (issue) {
        push("cast", issue);
      }
      continue;
    }
    const target = settings[socialId];
    if (socialType === "SNAPCHAT") {
      if (
        target?.type === "SNAPCHAT" &&
        !spotlightLocale.test(target.settings.locale)
      ) {
        push("locale", "Enter a Spotlight locale such as fr_CA");
      }
      const first = segments[0];
      const [issue] = spotlightErrors(first?.text ?? "", first?.media ?? []);
      if (issue) {
        push("spotlight", issue);
      }
      continue;
    }
    if (socialType === "GOOGLE_BUSINESS") {
      const issues = googleBusinessSubmissionIssues(
        target?.type === "GOOGLE_BUSINESS"
          ? target.settings
          : DEFAULT_GOOGLE_BUSINESS_SETTINGS,
        segments,
        (item) => item.mediaType
      );
      issues.forEach((message, index) => push(`business-${index}`, message));
      continue;
    }
    if (socialType === "PINTEREST") {
      if (target?.type !== "PINTEREST" || !target.settings.boardId) {
        push("board", "Choose a Pinterest board in channel options");
      }
      const issue = pinterestContentIssue(segments, (item) => item.mediaType);
      if (issue) {
        push("pin", issue);
      }
      continue;
    }
    if (
      socialType === "YOUTUBE" &&
      segments.length === 1 &&
      segments[0]?.media.length
    ) {
      const message = youtubeContentIssue(
        segments,
        (item) => item.mediaType,
        target?.type === "YOUTUBE" ? target.settings.ageRestriction : undefined
      );
      if (message) {
        push("content", message);
      }
      continue;
    }
    if (
      socialType === "TWITTER" &&
      target?.type === "TWITTER" &&
      target.settings.format === "article"
    ) {
      const [issue] = validateTwitterContent(target.settings, segments);
      if (issue) {
        push("article", issue);
      }
      continue;
    }
    if (socialType === "TIKTOK") {
      const choices = target?.type === "TIKTOK" ? target.settings : undefined;
      if (!choices) {
        push("privacy", "Choose TikTok privacy in channel options");
      }
      const segment = segments[0];
      const issue = tikTokSubmissionIssue(
        segment,
        segment?.media.map((item) => item.mediaType) ?? [],
        choices
      );
      if (issue) {
        push("content", issue);
      }
      continue;
    }
    if (socialType === "THREADS" && target?.type === "THREADS") {
      const topic = threadsTopicIssue(target.settings.topicTag);
      const preview = threadsPreviewIssue(
        target.settings.previewLink,
        Boolean(segments[0]?.media.length)
      );
      if (topic) {
        push("topic", topic);
      }
      if (preview) {
        push("preview", preview);
      }
    }
    if (socialType === "LINKEDIN") {
      const issue = linkedInContentIssue(
        target?.type === "LINKEDIN" ? target.settings : {},
        segments[0]?.media,
        segments[0]?.text ?? ""
      );
      if (issue) {
        push(issue.field, issue.message);
      } else {
        const message = linkedInMediaIssue(segments[0]?.media ?? []);
        if (message) {
          push("media", message);
        }
      }
    }
    if (socialType === "BLUESKY" && target?.type === "BLUESKY") {
      const card = blueskyCardIssue(
        target.settings.card,
        Boolean(segments[0]?.media.length)
      );
      if (card) {
        push("preview", card);
      }
      const issue = blueskyLanguageIssue(target.settings.languages);
      if (issue) {
        push("languages", issue);
      }
    }
    if (socialType === "BLUESKY") {
      const message = blueskySequenceIssue(segments, (item) => item.mediaType);
      if (message) {
        push("segment", message);
      }
      continue;
    }
    if (socialType === "FACEBOOK" && target?.type === "FACEBOOK") {
      const issue = facebookStoryIssue(target.settings, segments);
      if (issue) {
        push("story", issue);
        continue;
      }
    }
    if (socialType === "INSTAGRAM" && target?.type === "INSTAGRAM") {
      const issue = instagramContentIssue(target.settings, segments);
      if (issue) {
        push(target.settings.shareToStory ? "story" : "trialReels", issue);
        continue;
      }
    }
    if (
      socialType === "INSTAGRAM" &&
      segments.length === 1 &&
      segments[0]?.media.length
    ) {
      const segment = segments[0];
      const [issue] = instagramPostIssues(
        segment.text,
        segment.media.map((item) => item.mediaType)
      );
      if (issue) {
        push("media", issue);
      }
      continue;
    }
    if (socialType === "THREADS" && segments.length) {
      const message = threadsSequenceIssue(segments, (item) => item.mediaType);
      if (message) {
        push("segment", message);
      }
      continue;
    }
    const media = mediaIssue(socialType, segments);
    if (media) {
      push("media", media);
    } else if (
      segments.every((segment) => !segment.text.trim()) &&
      segments.every((segment) => segment.media.length === 0)
    ) {
      push("empty", "Write something or add media");
    }

    const limit = PLATFORM_CHARACTER_LIMITS[socialType];
    const over = limit
      ? segments.find((segment) => segment.text.length > limit)
      : undefined;
    if (limit && over) {
      push(
        "length",
        `${over.text.length - limit} characters over the ${limit.toLocaleString()} limit`
      );
    }
  }
  return issues;
}
