import {
  GOOGLE_BUSINESS_SUMMARY_LIMIT,
  googleBusinessSegmentIssues,
} from "@delulu/core/publishing/google-business";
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
    const errors = googleBusinessSegmentIssues(
      input.text,
      input.media.map((item) => item.mediaType)
    );
    return { valid: errors.length === 0, errors };
  },
};
