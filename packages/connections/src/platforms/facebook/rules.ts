import {
  FACEBOOK_MAX_IMAGES,
  facebookFeedMediaIssue,
} from "@delulu/core/publishing/facebook";
import type {
  PlatformRules,
  ValidateInput,
  ValidationResult,
} from "../../types";
import { MESSAGE_LIMIT } from "./constants";

/**
 * Facebook rules — the FACEBOOK slice of the old `platform-rules.ts`, plus the
 * publish-time constraints the provider enforced. Single-video platform: one
 * video (Reel) OR up to 10 images (album/feed); no mixing.
 */
export const facebookRules: PlatformRules = {
  maxLength: MESSAGE_LIMIT,
  media: {
    requiresVideo: false,
    requiresImage: false,
    requiresEither: false,
    allowsMultipleImages: true,
    allowsMultipleVideos: false,
    maxImages: FACEBOOK_MAX_IMAGES,
  },
  validate(input: ValidateInput): ValidationResult {
    const errors: string[] = [];

    if (input.text.length > MESSAGE_LIMIT) {
      errors.push(
        `Message exceeds Facebook's ${MESSAGE_LIMIT} character limit`
      );
    }

    const issue = facebookFeedMediaIssue(
      input.media.map((item) => item.mediaType)
    );
    if (issue) {
      errors.push(issue);
    }
    if (input.media.some((item) => !item.url?.trim())) {
      errors.push(
        "Each Facebook attachment must be an image or video with a URL"
      );
    }
    if (!(input.text.trim() || input.media.length)) {
      errors.push("Add text or media for Facebook");
    }

    return { valid: errors.length === 0, errors };
  },
};
