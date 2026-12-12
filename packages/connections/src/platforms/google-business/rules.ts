import { GOOGLE_BUSINESS_SUMMARY_LIMIT } from "@delulu/core/publishing/google-business";
import { getValidMediaUrls } from "@delulu/core/publishing/post";
import type {
  PlatformRules,
  ValidateInput,
  ValidationResult,
} from "../../types";
import { MAX_IMAGES } from "./constants";

/**
 * Local posts carry a summary and at most one photo. Video and documents are
 * rejected before any provider request so the failure is definite.
 */
export const googleBusinessRules: PlatformRules = {
  maxLength: GOOGLE_BUSINESS_SUMMARY_LIMIT,
  media: {
    requiresVideo: false,
    requiresImage: false,
    requiresEither: false,
    allowsMultipleImages: false,
    allowsMultipleVideos: false,
    maxImages: MAX_IMAGES,
  },
  validate(input: ValidateInput): ValidationResult {
    const errors: string[] = [];
    if (input.text.length > GOOGLE_BUSINESS_SUMMARY_LIMIT) {
      errors.push(
        `Google Business Profile posts are limited to ${GOOGLE_BUSINESS_SUMMARY_LIMIT} characters`
      );
    }
    const media = getValidMediaUrls(input.media);
    if (media.some((item) => item.mediaType !== "IMAGE")) {
      errors.push("Google Business Profile posts support photos only");
    }
    if (media.length > MAX_IMAGES) {
      errors.push("Google Business Profile posts support one photo");
    }
    return { valid: errors.length === 0, errors };
  },
};
