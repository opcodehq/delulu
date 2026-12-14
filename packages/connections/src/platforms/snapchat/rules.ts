import {
  spotlightErrors,
  spotlightLimits,
} from "@delulu/core/publishing/snapchat";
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
    const errors = spotlightErrors(text, media);
    return { valid: errors.length === 0, errors };
  },
};
