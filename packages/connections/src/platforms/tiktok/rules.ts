import {
  TIKTOK_CAPTION_LIMIT,
  TIKTOK_MAX_PHOTOS,
  tikTokMediaIssues,
} from "@delulu/core/publishing/tiktok";
import type {
  PlatformRules,
  ValidateInput,
  ValidationResult,
} from "../../types";

/**
 * TikTok rules — the TIKTOK slice of the old `platform-rules.ts` plus the
 * publish-time validation the provider used to do inline. TikTok accepts
 * either one video or a photo carousel, but never a mixture of the two.
 */
export const tiktokRules: PlatformRules = {
  maxLength: TIKTOK_CAPTION_LIMIT,
  media: {
    requiresVideo: false,
    requiresImage: false,
    requiresEither: true,
    allowsMultipleImages: true,
    allowsMultipleVideos: false,
    maxImages: TIKTOK_MAX_PHOTOS,
  },
  validate(input: ValidateInput): ValidationResult {
    const errors = tikTokMediaIssues(
      input.text,
      input.media.map((item) => (item.url?.trim() ? item.mediaType : undefined))
    );
    return { valid: errors.length === 0, errors };
  },
};
