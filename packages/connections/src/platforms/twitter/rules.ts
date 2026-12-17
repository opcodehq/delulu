import {
  TWITTER_MAX_IMAGES,
  twitterMediaErrors,
} from "@delulu/core/publishing/twitter";
import type {
  PlatformRules,
  ValidateInput,
  ValidationResult,
} from "../../types";
import { CHAR_LIMIT } from "./constants";

/**
 * Twitter/X rules — the TWITTER slice of the old `platform-rules.ts` (280-char
 * limit, up to 4 images, single video, no mixing) plus the light publish-time
 * validation the provider did inline. Media is optional (text-only tweets ok).
 */
export const twitterRules: PlatformRules = {
  maxLength: CHAR_LIMIT,
  media: {
    requiresVideo: false,
    requiresImage: false,
    requiresEither: false,
    allowsMultipleImages: true,
    allowsMultipleVideos: false,
    maxImages: TWITTER_MAX_IMAGES,
  },
  validate(input: ValidateInput): ValidationResult {
    const errors: string[] = [];

    if (input.text.length > CHAR_LIMIT) {
      errors.push(`Tweet exceeds X's ${CHAR_LIMIT} character limit`);
    }

    errors.push(...twitterMediaErrors(input.media));
    return { valid: errors.length === 0, errors };
  },
};
