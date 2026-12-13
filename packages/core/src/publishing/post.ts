import { z } from "zod";
import {
  type BlueskyCard,
  blueskyCardIssue,
  blueskyLanguageIssue,
  blueskyPostCid,
  blueskyPostUri,
} from "./bluesky";
import { isDestinationLink } from "./destination-link";
import {
  type GoogleBusinessSettings,
  googleBusinessSettingsSchema,
} from "./google-business";
import type { LinkCard } from "./link-card";
import {
  type LinkedInAudience,
  type LinkedInMention,
  type LinkedInPoll,
  linkedInAudiences,
  linkedInCardIssue,
  linkedInContentIssue,
  linkedInMentionIssue,
  linkedInMentionUrn,
  linkedInPollDurations,
  linkedInPollIssue,
  linkedInPostUrn,
} from "./linkedin";
import { pinterestSettingsSchema } from "./pinterest";
import { spotlightLocale } from "./snapchat";
import {
  threadsPreviewIssue,
  threadsReplyChoices,
  threadsTopicIssue,
} from "./threads";
import { type TwitterSettings, twitterSettingsSchema } from "./twitter";

import { youtubeCategoryIdPattern, youtubeRegionPattern } from "./youtube";

export type { GoogleBusinessSettings } from "./google-business";
export type { TwitterSettings } from "./twitter";

export const linkedInMentionsSchema = z
  .array(
    z.strictObject({
      start: z.number().int().nonnegative(),
      name: z.string().min(1),
      urn: z.string().regex(linkedInMentionUrn),
    })
  )
  .min(1)
  .readonly()
  .refine((items) => !linkedInMentionIssue(items));
export const linkedInPollSchema = z
  .strictObject({
    question: z.string(),
    options: z.array(z.string()).readonly(),
    duration: z.enum(linkedInPollDurations),
  })
  .refine((poll) => !linkedInPollIssue(poll));
const linkCardSchema = z.object({
  uri: z.string(),
  title: z.string(),
  description: z.string().optional(),
});
export const linkedInCardSchema = linkCardSchema.refine(
  (card) => !linkedInCardIssue(card)
);

export const videoTypes = ["MP4", "MOV", "MKV", "WEBM"];
export const allowedImageTypes = ["JPEG", "GIF", "PNG", "HEIC", "WEBP"];
export const documentTypes = ["PDF", "PPT", "PPTX", "DOC", "DOCX"];

export const allowedImageMimeTypes = new Set([
  "image/jpeg",
  "image/gif",
  "image/png",
]);

export const allowedVideoMimeTypes = new Set([
  "video/mp4",
  "video/quicktime",
  "video/x-matroska",
  "video/webm",
]);

export const SocialTypes = {
  DEFAULT: "DEFAULT",
  TWITTER: "TWITTER",
  LINKEDIN: "LINKEDIN",
  YOUTUBE: "YOUTUBE",
  INSTAGRAM: "INSTAGRAM",
  FACEBOOK: "FACEBOOK",
  TIKTOK: "TIKTOK",
  LENS: "LENS",
  THREADS: "THREADS",
  PINTEREST: "PINTEREST",
  FARCASTER: "FARCASTER",
  SNAPCHAT: "SNAPCHAT",
  BLUESKY: "BLUESKY",
  GOOGLE_BUSINESS: "GOOGLE_BUSINESS",
} as const;

export type SocialType = (typeof SocialTypes)[keyof typeof SocialTypes];
export const SocialTypeSchema = z.enum([
  "DEFAULT",
  "TWITTER",
  "LINKEDIN",
  "YOUTUBE",
  "INSTAGRAM",
  "FACEBOOK",
  "TIKTOK",
  "LENS",
  "THREADS",
  "PINTEREST",
  "FARCASTER",
  "SNAPCHAT",
  "BLUESKY",
  "GOOGLE_BUSINESS",
]);

// Implement it later, once basic features are one
export const platformPostSchema = z.object({
  platformPostId: z.string(),
  socialId: z.string(),
  socialType: SocialTypeSchema,
  platformPostUrl: z.string(),
});

export const privacyStatusSchema = z.enum(["PUBLIC", "PRIVATE", "UNLISTED"]);

export const SocialProviderSchema = z.object({
  socialId: z.string(),
  name: z.string(),
  socialType: SocialTypeSchema,
});

export type SocialProviderType = z.infer<typeof SocialProviderSchema>;

export const mediaSchema = z.object({
  id: z.string().optional(),
  url: z.string().optional(),
  mediaType: z.enum(["IMAGE", "VIDEO", "DOCUMENT"]),
  bucketUrl: z.string().optional(),
  bucketKey: z.string().optional(),
  altText: z.string().optional(),
  thumbnailBucketUrl: z.string().optional(),
  thumbnailBucketKey: z.string().optional(),
  thumbnailMediaId: z.string().optional(),
  thumbnailTimestamp: z.number().optional(), // Timestamp in seconds when video frame was extracted
  durationSeconds: z.number().nonnegative().optional(),
});

export type MediaType = z.infer<typeof mediaSchema>;

export const getValidMediaUrls = (media: MediaType[]) => {
  return media
    .filter((m) => typeof m.url === "string" && typeof m.url !== "undefined")
    .map((m) => {
      return {
        url: m.url,
        mediaType: m.mediaType,
        altText: m.altText,
        thumbnailBucketUrl: m.thumbnailBucketUrl,
        thumbnailBucketKey: m.thumbnailBucketKey,
        thumbnailTimestamp: m.thumbnailTimestamp,
        durationSeconds: m.durationSeconds,
        bucketUrl: m.bucketUrl,
        bucketKey: m.bucketKey,
      };
    })
    .filter(Boolean);
};

export const contentSchema = z.object({
  delayMinutes: z.number().nonnegative().optional(),
  id: z.string().optional(),
  order: z.number(),
  name: z.string(),
  title: z.string().optional(),
  media: z.array(mediaSchema),
  text: z.string(),
  tags: z.array(z.string()).optional().default([]),
  socialId: z.string().optional(),
});

export type ContentType = z.infer<typeof contentSchema>;

export const alternativeContentSchema = z.array(
  z.object({
    socialProvider: SocialProviderSchema,
    content: z.array(contentSchema),
  })
);

export type AlternativeContentType = z.infer<typeof alternativeContentSchema>;

export const postSchema = z.object({
  id: z.string().optional(),
  content: z.array(contentSchema),
  alternativeContent: alternativeContentSchema.default([]),
  scheduledTime: z.date().optional(),
  orgId: z.string().optional(),
});

export type FullPostType = z.infer<typeof postSchema>;

// Note: providerSettingSchema is defined later after tikTokSettingsSchema
// This is a forward reference that will be resolved at runtime
export const SocialPublishInputSchema = z.object({
  postId: z.string(),
  socialProviderId: z.string(),
  content: z.array(contentSchema),
  providerSettings: z.lazy(() => providerSettingSchema).optional(),
});

export type SocialPublishInputType = z.infer<typeof SocialPublishInputSchema>;

export const savePostInputSchema = z.object({
  ...postSchema.shape,
  content: z.array(contentSchema),
  alternativeContent: z.array(
    z.object({
      socialProvider: SocialProviderSchema,
      content: z.array(contentSchema),
    })
  ),
  socialProviders: z.array(SocialProviderSchema),
});

export type SavePostInputType = z.infer<typeof savePostInputSchema>;

export const updatePostInputSchema = z.object({
  ...savePostInputSchema.shape,
  postId: z.string(),
});

export type UpdatePostInput = z.infer<typeof updatePostInputSchema>;

export const YoutubeContentType = z.object({
  id: z.string(),
  YoutubeTokenId: z.string(),
  postId: z.string(),
  videoTags: z.array(z.string()),
  title: z.string(),
  description: z.string(),
  thumbnail: z.string(),
  video: z.string(),
  createdAt: z.date(),
  updatedAt: z.date(),
  orgId: z.string().optional(),
});

export const updateYoutubePostSchema = YoutubeContentType.partial().extend({
  content: z.array(postSchema),
});

export type UpdateYoutubePostInput = z.infer<typeof updateYoutubePostSchema>;

export const postTweetInputSchema = z.object({
  tokenId: z.string(),
  tweets: z.array(contentSchema),
});

export type PostTweetInput = z.infer<typeof postTweetInputSchema>;

export const postToLinkedInInputSchema = z.object({
  socialId: z.string(),
  content: z.array(contentSchema.extend({ media: z.array(mediaSchema) })),
  postId: z.string(),
});

export type PostToLinkedInInput = z.infer<typeof postToLinkedInInputSchema>;

export function getFileType(url: string): "image" | "video" | "unknown" {
  const extension = url.split(".").pop()?.toUpperCase();
  if (extension) {
    if (allowedImageTypes.includes(extension)) {
      return "image";
    }
    if (videoTypes.includes(extension)) {
      return "video";
    }
  }
  return "unknown";
}

export const postReturnSchema = z.object({
  platformPostId: z.string(),
  postId: z.string(),
  platformId: z.string(),
  platformPostUrl: z.string(),
  postedAt: z.date(),
});

export type PostReturnType = z.infer<typeof postReturnSchema>;

export const tikTokPrivacyLevels = {
  SELF_ONLY: "SELF_ONLY",
  MUTUAL_FOLLOW_FRIENDS: "MUTUAL_FOLLOW_FRIENDS",
  PUBLIC_TO_EVERYONE: "PUBLIC_TO_EVERYONE",
  FOLLOWER_OF_CREATOR: "FOLLOWER_OF_CREATOR",
} as const;

export type TiktokPrivacyLevels =
  (typeof tikTokPrivacyLevels)[keyof typeof tikTokPrivacyLevels];

// Extract values as readonly tuple for Zod enum
export const tikTokPrivacyValues = [
  tikTokPrivacyLevels.SELF_ONLY,
  tikTokPrivacyLevels.MUTUAL_FOLLOW_FRIENDS,
  tikTokPrivacyLevels.PUBLIC_TO_EVERYONE,
  tikTokPrivacyLevels.FOLLOWER_OF_CREATOR,
] as const;

export const promotionContentTypes = {
  NONE: "NONE",
  SELF: "SELF",
  PAID: "PAID",
  BOTH: "BOTH",
} as const;

export type PromotionContentType =
  (typeof promotionContentTypes)[keyof typeof promotionContentTypes];

// Extract values as readonly tuple for Zod enum
export const promotionContentValues = [
  promotionContentTypes.NONE,
  promotionContentTypes.SELF,
  promotionContentTypes.PAID,
  promotionContentTypes.BOTH,
] as const;

// TikTok Settings Schema - simplified with single promotion field
export const tikTokSettingsSchema = z
  .object({
    privacy: z.enum(tikTokPrivacyValues),
    allowComments: z.boolean().default(false),
    allowDuet: z.boolean().default(false),
    allowStitch: z.boolean().default(false),
    promotionContent: z.enum(promotionContentValues).default("NONE"),
    /** Label the post as AI-generated content (`is_aigc`). */
    isAigc: z.boolean().optional(),
  })
  .refine(
    (data) => {
      // Paid partnerships and BOTH cannot have privacy level "SELF_ONLY"
      if (
        (data.promotionContent === "PAID" ||
          data.promotionContent === "BOTH") &&
        data.privacy === "SELF_ONLY"
      ) {
        return false;
      }
      return true;
    },
    {
      message: "Paid partnerships cannot have privacy level set to 'Only me'",
    }
  );

export type TikTokSettings = z.infer<typeof tikTokSettingsSchema>;

// Graduation strategies for trial reels
export const instagramGraduationStrategies = {
  MANUAL: "MANUAL",
  SS_PERFORMANCE: "SS_PERFORMANCE",
} as const;

export type InstagramGraduationStrategy =
  keyof typeof instagramGraduationStrategies;

export const instagramSettingsSchema = z.object({
  shareToFeed: z.boolean().default(true),
  shareToStory: z.boolean().default(false),
  trialReels: z.boolean().default(false),
  graduationStrategy: z.enum(["MANUAL", "SS_PERFORMANCE"]).default("MANUAL"),
});

export type InstagramSettings = z.infer<typeof instagramSettingsSchema>;

// Zod schema for provider settings (must be before SocialPublishInputSchema)
export const blueskyPostRef = z.object({
  uri: z.string().regex(blueskyPostUri),
  cid: z.string().regex(blueskyPostCid),
});
export const blueskyReference = z.object({
  kind: z.enum(["quote", "reply"]),
  post: blueskyPostRef,
  root: blueskyPostRef,
});
export const providerSettingSchema = z.discriminatedUnion("type", [
  z.object({
    socialProviderId: z.string(),
    type: z.literal(SocialTypes.TIKTOK),
    settings: tikTokSettingsSchema,
  }),
  z.object({
    socialProviderId: z.string(),
    type: z.literal(SocialTypes.YOUTUBE),
    settings: z.object({
      privacy: z.enum(["PUBLIC", "PRIVATE", "UNLISTED"]),
      madeForKids: z.boolean(),
      ageRestriction: z.boolean().optional(),
      containsSyntheticMedia: z.boolean().optional(),
      hasPaidProductPlacement: z.boolean().optional(),
      category: z
        .object({
          id: z.string().regex(youtubeCategoryIdPattern),
          regionCode: z.string().regex(youtubeRegionPattern),
        })
        .optional(),
    }),
  }),
  z.object({
    socialProviderId: z.string(),
    type: z.literal(SocialTypes.INSTAGRAM),
    settings: instagramSettingsSchema,
  }),
  z.object({
    socialProviderId: z.string(),
    type: z.literal(SocialTypes.FACEBOOK),
    settings: z.object({
      privacy: z.enum(["PUBLIC", "FRIENDS", "ONLY_ME"]),
      shareToStory: z.boolean().optional(),
      destinationLink: z.string().refine(isDestinationLink).optional(),
    }),
  }),
  z.object({
    socialProviderId: z.string(),
    type: z.literal(SocialTypes.TWITTER),
    settings: twitterSettingsSchema,
  }),
  z.object({
    socialProviderId: z.string(),
    type: z.literal(SocialTypes.LINKEDIN),
    settings: z
      .object({
        visibility: z.enum(linkedInAudiences),
        disableResharing: z.boolean().optional(),
        card: linkedInCardSchema.optional(),
        poll: linkedInPollSchema.optional(),
        mentions: linkedInMentionsSchema.optional(),
        reshareOf: z.string().regex(linkedInPostUrn).optional(),
      })
      .refine((values) => !linkedInContentIssue(values)),
  }),
  z.object({
    socialProviderId: z.string(),
    type: z.literal(SocialTypes.THREADS),
    settings: z.object({
      replyControl: z.enum(threadsReplyChoices),
      topicTag: z
        .string()
        .refine((value) => !threadsTopicIssue(value))
        .optional(),
      previewLink: z
        .string()
        .refine((value) => !threadsPreviewIssue(value))
        .optional(),
    }),
  }),
  z.object({
    socialProviderId: z.string(),
    type: z.literal(SocialTypes.PINTEREST),
    settings: pinterestSettingsSchema,
  }),
  z.object({
    socialProviderId: z.string(),
    type: z.literal(SocialTypes.FARCASTER),
    settings: z.object({
      channelId: z.string().optional(),
    }),
  }),
  z.object({
    socialProviderId: z.string(),
    type: z.literal(SocialTypes.SNAPCHAT),
    settings: z.object({ locale: z.string().regex(spotlightLocale) }),
  }),
  z.object({
    socialProviderId: z.string(),
    type: z.literal(SocialTypes.BLUESKY),
    settings: z.object({
      replyDisabled: z.boolean().optional(),
      card: linkCardSchema.refine((card) => !blueskyCardIssue(card)).optional(),
      reference: blueskyReference.optional(),
      languages: z
        .array(z.string())
        .refine((tags) => !blueskyLanguageIssue(tags))
        .readonly()
        .optional(),
    }),
  }),
  z.object({
    socialProviderId: z.string(),
    type: z.literal(SocialTypes.GOOGLE_BUSINESS),
    settings: googleBusinessSettingsSchema,
  }),
  z.object({
    socialProviderId: z.string(),
    type: z.literal(SocialTypes.DEFAULT),
    settings: z.object({}).strict(),
  }),
  z.object({
    socialProviderId: z.string(),
    type: z.literal(SocialTypes.LENS),
    settings: z.object({}).strict(),
  }),
]);

// Provider-specific settings types
export interface YouTubeSettings {
  privacy: "PUBLIC" | "PRIVATE" | "UNLISTED";
  madeForKids: boolean;
  ageRestriction?: boolean;
  containsSyntheticMedia?: boolean;
  hasPaidProductPlacement?: boolean;
  category?: { id: string; regionCode: string };
}

export interface FacebookSettings {
  shareToStory?: boolean;
  destinationLink?: string;
  privacy: "PUBLIC" | "FRIENDS" | "ONLY_ME";
}

export interface LinkedInSettings {
  visibility: LinkedInAudience;
  disableResharing?: boolean;
  card?: LinkCard;
  poll?: LinkedInPoll;
  mentions?: readonly LinkedInMention[];
  reshareOf?: string;
}

export interface ThreadsSettings {
  replyControl: (typeof threadsReplyChoices)[number];
  topicTag?: string;
  previewLink?: string;
}

export interface PinterestSettings {
  boardId?: string;
  boardSectionId?: string;
  destinationLink?: string;
}

export interface FarcasterSettings {
  channelId?: string;
}

export interface BlueskySettings {
  card?: BlueskyCard;
  reference?: z.infer<typeof blueskyReference>;
  replyDisabled?: boolean;
  languages?: readonly string[];
}

// Simple discriminated union for provider settings
export type ProviderSetting =
  | {
      socialProviderId: string;
      type: typeof SocialTypes.TIKTOK;
      settings: TikTokSettings;
    }
  | {
      socialProviderId: string;
      type: typeof SocialTypes.YOUTUBE;
      settings: YouTubeSettings;
    }
  | {
      socialProviderId: string;
      type: typeof SocialTypes.INSTAGRAM;
      settings: InstagramSettings;
    }
  | {
      socialProviderId: string;
      type: typeof SocialTypes.FACEBOOK;
      settings: FacebookSettings;
    }
  | {
      socialProviderId: string;
      type: typeof SocialTypes.TWITTER;
      settings: TwitterSettings;
    }
  | {
      socialProviderId: string;
      type: typeof SocialTypes.LINKEDIN;
      settings: LinkedInSettings;
    }
  | {
      socialProviderId: string;
      type: typeof SocialTypes.THREADS;
      settings: ThreadsSettings;
    }
  | {
      socialProviderId: string;
      type: typeof SocialTypes.PINTEREST;
      settings: PinterestSettings;
    }
  | {
      socialProviderId: string;
      type: typeof SocialTypes.FARCASTER;
      settings: FarcasterSettings;
    }
  | {
      socialProviderId: string;
      type: typeof SocialTypes.SNAPCHAT;
      settings: { locale: string };
    }
  | {
      socialProviderId: string;
      type: typeof SocialTypes.BLUESKY;
      settings: BlueskySettings;
    }
  | {
      socialProviderId: string;
      type: typeof SocialTypes.GOOGLE_BUSINESS;
      settings: GoogleBusinessSettings;
    }
  | {
      socialProviderId: string;
      type: typeof SocialTypes.DEFAULT;
      settings: Record<string, never>;
    }
  | {
      socialProviderId: string;
      type: typeof SocialTypes.LENS;
      settings: Record<string, never>;
    };
