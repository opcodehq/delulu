import { spotlightLimits } from "@delulu/core/publishing/snapchat";
import type { PlatformMeta, PlatformRules } from "../../types";

export const snapchatMeta: PlatformMeta = {
  name: "Snapchat Spotlight",
  icon: "snapchat",
  editor: "normal",
  capabilities: {
    publish: true,
    analytics: false,
    supportsDM: false,
    multiStepConnect: false,
    supportsThreads: false,
    supportsStories: false,
    supportsDocuments: false,
  },
};
export const snapchatRules: PlatformRules = {
  maxLength: spotlightLimits.maxDescription,
  media: {
    requiresVideo: true,
    requiresImage: false,
    requiresEither: false,
    allowsMultipleImages: false,
    allowsMultipleVideos: false,
    maxImages: 0,
  },
  validate({ text, media }) {
    const errors: string[] = [];
    const video = media[0];
    if (media.length !== 1 || video?.mediaType !== "VIDEO") {
      errors.push("Spotlight requires one MP4 video");
    }
    const seconds = video?.durationSeconds;
    if (
      seconds !== undefined &&
      (!Number.isFinite(seconds) ||
        seconds < spotlightLimits.minDuration ||
        seconds > spotlightLimits.maxDuration)
    ) {
      errors.push("Spotlight videos must be 5 to 300 seconds long");
    }
    if (Array.from(text).length > spotlightLimits.maxDescription) {
      errors.push("Spotlight descriptions can contain up to 160 characters");
    }
    return { valid: errors.length === 0, errors };
  },
};
