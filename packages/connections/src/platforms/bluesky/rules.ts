import { blueskySegmentIssue } from "@delulu/core/publishing/bluesky";
import { getValidMediaUrls } from "@delulu/core/publishing/post";
import type {
  PlatformRules,
  ValidateInput,
  ValidationResult,
} from "../../types";
import { CHARACTER_LIMIT, MAX_IMAGES } from "./constants";

export const blueskyRules: PlatformRules = {
  maxLength: CHARACTER_LIMIT,
  media: {
    requiresVideo: false,
    requiresImage: false,
    requiresEither: false,
    allowsMultipleImages: true,
    allowsMultipleVideos: false,
    maxImages: MAX_IMAGES,
  },
  validate(input: ValidateInput): ValidationResult {
    const valid = getValidMediaUrls(input.media);
    const issue =
      valid.length !== input.media.length ||
      valid.some((item) => !item.url?.trim())
        ? "Each attachment must be a valid image or video"
        : blueskySegmentIssue(
            input.text,
            valid.map((item) => item.mediaType)
          );
    return { valid: !issue, errors: issue ? [issue] : [] };
  },
};
