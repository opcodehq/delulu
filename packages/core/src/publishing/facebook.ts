import { z } from "zod";
import { isDestinationLink } from "./destination-link";
import { type StorySegments, storyContentIssue } from "./story";

/**
 * Facebook Page Picture Data Schema
 */
export const FacebookPagePictureDataSchema = z.object({
  url: z.string(),
  width: z.number(),
  height: z.number(),
  is_silhouette: z.boolean(),
});

/**
 * Facebook Page Picture Schema
 */
export const FacebookPagePictureSchema = z.object({
  data: FacebookPagePictureDataSchema,
});

/**
 * Facebook Page Cover Schema
 */
export const FacebookPageCoverSchema = z.object({
  id: z.string(),
  source: z.string(),
  offset_y: z.number(),
});

/**
 * Complete Facebook Page Schema (includes sensitive access_token)
 * Used for backend storage and processing only
 */
export const FacebookPageWithTokenSchema = z.object({
  id: z.string(),
  name: z.string(),
  access_token: z.string(),
  category: z.string(),
  picture: FacebookPagePictureSchema.optional(),
  cover: FacebookPageCoverSchema.optional(),
  link: z.string().optional(),
  followers_count: z.number().optional(),
  fan_count: z.number().optional(),
  verification_status: z.string().optional(),
});

/**
 * Public Facebook Page Schema (excludes sensitive access_token)
 * Used for frontend interfaces and API responses
 */
export const FacebookPagePublicSchema = FacebookPageWithTokenSchema.omit({
  access_token: true,
});

/**
 * Facebook Page Connection Input Schema
 * Used for connecting a Facebook page (frontend to backend)
 */
export const FacebookPageConnectionSchema = z.object({
  pageId: z.string(),
  pageName: z.string(),
  code: z.string(),
});

/**
 * Facebook Page Connection Response Schema
 */
export const FacebookPageConnectionResponseSchema = z.object({
  status: z.enum(["connected", "transfer_required"]),
  connectionId: z.string().optional(),
  sourceWorkspaceId: z.string().optional(),
});

// Export TypeScript types derived from Zod schemas
export type FacebookPagePictureData = z.infer<
  typeof FacebookPagePictureDataSchema
>;
export type FacebookPagePicture = z.infer<typeof FacebookPagePictureSchema>;
export type FacebookPageCover = z.infer<typeof FacebookPageCoverSchema>;
export type FacebookPageWithToken = z.infer<typeof FacebookPageWithTokenSchema>;
export type FacebookPagePublic = z.infer<typeof FacebookPagePublicSchema>;
export type FacebookPageConnection = z.infer<
  typeof FacebookPageConnectionSchema
>;
export type FacebookPageConnectionResponse = z.infer<
  typeof FacebookPageConnectionResponseSchema
>;

/**
 * Array schemas for multiple pages
 */
export const FacebookPagesWithTokenSchema = z.array(
  FacebookPageWithTokenSchema
);
export const FacebookPagesPublicSchema = z.array(FacebookPagePublicSchema);

// Array types
export type FacebookPagesWithToken = z.infer<
  typeof FacebookPagesWithTokenSchema
>;
export type FacebookPagesPublic = z.infer<typeof FacebookPagesPublicSchema>;

// Older drafts may contain profile-only audiences. Never widen those on a Page.
export function facebookPageAudienceIssue(
  privacy: string,
  write?: {
    readonly intent?: "draft" | "schedule" | "publish_now";
    readonly scheduledAt?: string | null;
  }
) {
  const draft =
    write &&
    (write.intent === "draft" ||
      (write.intent === undefined && write.scheduledAt == null));
  if (
    privacy === "PUBLIC" ||
    (draft && (privacy === "FRIENDS" || privacy === "ONLY_ME"))
  ) {
    return;
  }
  return "Facebook Page publishing supports public posts only. Select Public explicitly or remove the Page.";
}

export const FACEBOOK_MAX_IMAGES = 10;

export function facebookFeedMediaIssue(types: readonly (string | undefined)[]) {
  let videos = 0;
  for (const type of types) {
    if (!type) {
      return "Choose ready Facebook attachments from this workspace";
    }
    const kind = type.toUpperCase();
    if (kind === "VIDEO") {
      videos++;
    } else if (kind !== "IMAGE") {
      return "Each Facebook attachment must be an image or video";
    }
  }
  if (videos > 1) {
    return "Facebook supports only one video per post";
  }
  if (videos && types.length > 1) {
    return "Facebook does not support mixing videos and images";
  }
  if (types.length > FACEBOOK_MAX_IMAGES) {
    return `Facebook supports at most ${FACEBOOK_MAX_IMAGES} images`;
  }
}

export function facebookLinkIssue(
  link: string | undefined,
  segments: readonly { readonly media: readonly unknown[] }[]
) {
  if (!link) {
    return;
  }
  if (!isDestinationLink(link)) {
    return "Enter an HTTP or HTTPS link without credentials.";
  }
  if (segments.length !== 1 || segments[0]?.media.length) {
    return "Facebook Page links require a single message without media.";
  }
}

export function facebookStoryIssue(
  settings: {
    readonly shareToStory?: boolean;
    readonly destinationLink?: string;
  },
  segments: StorySegments
) {
  if (!settings.shareToStory) {
    return;
  }
  if (settings.destinationLink) {
    return "Remove the Page link for a Facebook Story";
  }
  const issue = storyContentIssue("a Facebook Story", segments);
  if (issue) {
    return issue;
  }
  const media = segments[0].media[0];
  if (media.mediaType === "DOCUMENT") {
    return "Use one image or video for a Facebook Story";
  }
  if (media.mediaType === "VIDEO") {
    return videoDurationIssue(media.durationSeconds);
  }
}

function videoDurationIssue(seconds: number | string | null | undefined) {
  if (seconds != null && !(Number(seconds) >= 3 && Number(seconds) <= 60)) {
    return "Use a video between 3 and 60 seconds for a Facebook Story";
  }
}

const photoFormats = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/bmp",
  "image/tiff",
]);
export interface FacebookStoryMedia {
  mediaType: string;
  mimeType: string;
  sizeBytes: number | string;
  durationSeconds: number | string | null;
  width: number | null;
  height: number | null;
  altText: string | null;
}
export function facebookStoryMediaIssue(media: FacebookStoryMedia | undefined) {
  if (!media) {
    return "Choose a ready media file from this workspace for the Facebook Story";
  }
  if (media.altText?.trim()) {
    return "Remove the media description for a Facebook Story";
  }
  if (media.mediaType === "image") {
    if (
      !(
        photoFormats.has(media.mimeType) &&
        Number(media.sizeBytes) > 0 &&
        Number(media.sizeBytes) <= 10_000_000
      )
    ) {
      return "Use a JPEG, PNG, GIF, BMP or TIFF up to 10 MB for a Facebook Story";
    }
    return;
  }
  if (media.mediaType !== "video" || media.mimeType !== "video/mp4") {
    return "Use an image or MP4 for a Facebook Story";
  }
  const duration = videoDurationIssue(media.durationSeconds);
  if (duration) {
    return duration;
  }
  if (
    (media.width !== null && media.width < 540) ||
    (media.height !== null && media.height < 960) ||
    (media.width !== null &&
      media.height !== null &&
      media.width * 16 !== media.height * 9)
  ) {
    return "Use a vertical 9:16 video at least 540 × 960 for a Facebook Story";
  }
}
