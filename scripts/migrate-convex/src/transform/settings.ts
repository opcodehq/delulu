import { isLinkedInAudience } from "@delulu/core/publishing/linkedin";
import { tikTokSettingsSchema } from "@delulu/core/publishing/post";
import { TransformFatal } from "./context";
/**
 * Default `PlatformSettings` per platform. Reproduced from
 * `packages/client/src/post-write.ts` (`settingsFor` is not exported and the
 * client is a browser bundle); the migrator stays dependency-light and
 * self-contained so it survives Convex-package deletion. Keep in sync with the
 * `PlatformSettings` union in `packages/core/src/domain/post-target.ts`.
 */
export interface PlatformSettingsValue {
  readonly platform: string;
  readonly values: Record<string, unknown>;
}

export class UnsupportedPlatformError extends Error {
  constructor(platform: string) {
    super(`Unsupported connection platform for settings: ${platform}`);
    this.name = "UnsupportedPlatformError";
  }
}

export const settingsFor = (
  platform: string,
  privacy?: string
): PlatformSettingsValue => {
  switch (platform.toUpperCase()) {
    case "BLUESKY":
      return { platform: "BLUESKY", values: {} };
    case "FACEBOOK":
      return {
        platform: "FACEBOOK",
        values: {
          privacy:
            privacy === "FRIENDS" || privacy === "ONLY_ME" ? privacy : "PUBLIC",
        },
      };
    case "FARCASTER":
      return { platform: "FARCASTER", values: {} };
    case "INSTAGRAM":
      return {
        platform: "INSTAGRAM",
        values: {
          shareToFeed: true,
          shareToStory: false,
          trialReels: false,
          graduationStrategy: "MANUAL",
        },
      };
    case "LINKEDIN": {
      const visibility = privacy ?? "PUBLIC";
      if (!isLinkedInAudience(visibility)) {
        throw new TransformFatal("Cannot safely import LinkedIn audience");
      }
      return { platform: "LINKEDIN", values: { visibility } };
    }
    case "PINTEREST":
      return { platform: "PINTEREST", values: {} };
    case "THREADS":
      return { platform: "THREADS", values: { replyControl: "everyone" } };
    case "TIKTOK":
      throw new TransformFatal(
        "Cannot infer TikTok audience from legacy post privacy"
      );
    case "TWITTER":
      return { platform: "TWITTER", values: { replyRestriction: "everyone" } };
    case "YOUTUBE":
      return {
        platform: "YOUTUBE",
        values: {
          privacy:
            privacy === "PRIVATE" || privacy === "UNLISTED"
              ? privacy
              : "PUBLIC",
          madeForKids: false,
        },
      };
    default:
      throw new UnsupportedPlatformError(platform);
  }
};

/** A generic post privacy value cannot authorize TikTok delivery. */
export const tiktokSettingsFrom = (input: unknown): PlatformSettingsValue => {
  const parsed = tikTokSettingsSchema.safeParse(input);
  if (!parsed.success) {
    throw new TransformFatal(
      "Cannot safely import TikTok audience or disclosure"
    );
  }
  return { platform: "TIKTOK", values: parsed.data };
};
