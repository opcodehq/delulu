import { z } from "zod";

const POST_ID = /^[1-9]\d{0,19}$/;
const POST_PATH =
  /^\/(?:[A-Za-z0-9_]+\/status|i\/web\/status|i\/status)\/([1-9]\d{0,19})\/?$/;
const POST_HOSTS = new Set([
  "x.com",
  "www.x.com",
  "twitter.com",
  "www.twitter.com",
  "mobile.twitter.com",
]);

/** Keep snowflake IDs as strings, including when pasted from an X post URL. */
export function parseTwitterPostId(value: string): string | undefined {
  const input = value.trim();
  if (POST_ID.test(input)) {
    return input;
  }
  try {
    const url = new URL(input);
    if (
      url.protocol !== "https:" ||
      !POST_HOSTS.has(url.hostname) ||
      url.port ||
      url.username ||
      url.password
    ) {
      return undefined;
    }
    return POST_PATH.exec(url.pathname)?.[1];
  } catch {
    return undefined;
  }
}

export const twitterReplyChoices = [
  "everyone",
  "following",
  "mentioned",
  "verified",
  "subscribers",
] as const;
export const xPollLimits = {
  minChoices: 2,
  maxChoices: 4,
  maxLength: 25,
  minMinutes: 5,
  maxMinutes: 10_080,
} as const;
export const validPollChoice = (value: string) =>
  Boolean(value.trim()) && [...value].length <= xPollLimits.maxLength;
export const twitterPollSchema = z
  .object({
    options: z
      .array(z.string().refine(validPollChoice))
      .min(xPollLimits.minChoices)
      .max(xPollLimits.maxChoices)
      .readonly(),
    durationMinutes: z
      .number()
      .int()
      .min(xPollLimits.minMinutes)
      .max(xPollLimits.maxMinutes),
  })
  .strict();
export type TwitterPoll = z.infer<typeof twitterPollSchema>;

export function twitterPollIssue(
  settings: {
    readonly poll?: TwitterPoll;
    readonly quoteTweetId?: string;
    readonly format?: string;
  },
  hasMedia: boolean
) {
  if (settings.poll === undefined) {
    return;
  }
  if (!twitterPollSchema.safeParse(settings.poll).success) {
    return "An X poll needs 2–4 choices of 1–25 characters and a duration of 5–10,080 whole minutes";
  }
  if (
    settings.format === "article" ||
    settings.quoteTweetId?.trim() ||
    hasMedia
  ) {
    return "An X poll cannot share the first post with media, a quote or an Article";
  }
}

export const twitterSettingsSchema = z.object({
  replyRestriction: z.enum(twitterReplyChoices),
  poll: twitterPollSchema.optional(),
  format: z.enum(["post", "article"]).optional(),
  replyToTweetId: z
    .string()
    .refine(
      (value) => Boolean(parseTwitterPostId(value)),
      "Enter a valid X reply target"
    )
    .optional(),
  quoteTweetId: z
    .string()
    .refine(
      (value) => !value.trim() || Boolean(parseTwitterPostId(value)),
      "Enter an X post ID or https://x.com/.../status/... URL"
    )
    .optional(),
  articleTitle: z.string().max(100).optional(),
});
export type TwitterSettings = z.infer<typeof twitterSettingsSchema>;

export function twitterReplyIssue(
  settings: Pick<TwitterSettings, "replyToTweetId" | "quoteTweetId" | "format">
) {
  const parent = settings.replyToTweetId;
  if (parent === undefined) {
    return;
  }
  if (typeof parent !== "string" || !parseTwitterPostId(parent)) {
    return "Enter a valid X post ID or URL to reply to";
  }
  if (settings.format === "article" || settings.quoteTweetId?.trim()) {
    return "An X reply cannot also be a quote or an Article";
  }
}

export const TWITTER_MAX_IMAGES = 4;
const gifPath = /^[^?#]*\.gif(?:[?#]|$)/i;
interface TwitterAttachment {
  readonly mediaType: string;
  readonly mimeType?: string;
  readonly url?: string;
  readonly bucketUrl?: string;
  readonly bucketKey?: string;
}

export function twitterMediaErrors(media: readonly TwitterAttachment[]) {
  const errors: string[] = [];
  const videos = media.filter((m) => m.mediaType === "VIDEO");
  const images = media.filter((m) => m.mediaType === "IMAGE");

  if (media.some((item) => item.mediaType === "DOCUMENT")) {
    errors.push("X posts cannot contain documents");
  }
  if (
    media.length > 1 &&
    media.some(
      (item) =>
        item.mimeType?.toLowerCase() === "image/gif" ||
        [item.url, item.bucketUrl, item.bucketKey].some(
          (path) => path && gifPath.test(path)
        )
    )
  ) {
    errors.push("An animated GIF must be the only attachment on an X post");
  }
  if (videos.length > 1) {
    errors.push("X supports only one video per tweet");
  }
  if (videos.length > 0 && images.length > 0) {
    errors.push("X does not support mixing videos and images");
  }
  if (images.length > TWITTER_MAX_IMAGES) {
    errors.push(`X supports at most ${TWITTER_MAX_IMAGES} images per tweet`);
  }

  return errors;
}

/** Shared by composer, service validation and the provider boundary. */
export function validateTwitterContent(
  settings: TwitterSettings,
  segments: readonly {
    readonly text: string;
    readonly media?: readonly {
      readonly id?: string;
      readonly mediaType?: string;
    }[];
  }[]
): string[] {
  const errors: string[] = [];
  const replyIssue = twitterReplyIssue(settings);
  if (replyIssue) {
    errors.push(replyIssue);
  }
  const issue = twitterPollIssue(settings, Boolean(segments[0]?.media?.length));
  if (issue) {
    errors.push(issue);
  }
  if (!twitterReplyChoices.includes(settings.replyRestriction)) {
    errors.push("Unknown X reply audience");
  }
  if (
    settings.quoteTweetId?.trim() &&
    !parseTwitterPostId(settings.quoteTweetId)
  ) {
    errors.push("Enter a valid X post ID or post URL to quote");
  }
  if (settings.format === "article") {
    if (!settings.articleTitle?.trim()) {
      errors.push("Add a title for your X Article");
    }
    if ((settings.articleTitle?.length ?? 0) > 100) {
      errors.push("X Article titles must be 100 characters or fewer");
    }
    if (segments.length !== 1) {
      errors.push("X Articles need one content segment, not a thread");
    }
    if (!segments[0]?.text.trim()) {
      errors.push("Add a body for your X Article");
    }
    if (settings.quoteTweetId?.trim()) {
      errors.push("X Articles cannot quote a post");
    }
    if (
      segments.some(
        (segment) =>
          (segment.media?.length ?? 0) > 1 ||
          segment.media?.some(
            (media) =>
              media.mediaType !== undefined && media.mediaType !== "IMAGE"
          )
      )
    ) {
      errors.push("X Articles support one optional cover image");
    }
    if (settings.replyRestriction !== "everyone") {
      errors.push("Reply restrictions are only available for X posts");
    }
  }
  return errors;
}
