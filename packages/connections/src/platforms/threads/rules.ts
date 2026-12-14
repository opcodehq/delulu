import {
  THREADS_CAPTION_LIMIT,
  THREADS_CAROUSEL_LIMIT,
  threadsSegmentIssue,
} from "@delulu/core/publishing/threads";
import type {
  PlatformRules,
  ValidateInput,
  ValidationResult,
} from "../../types";

/** Threads supports text, a single media item, or up to 20 mixed carousel items. */
export const threadsRules: PlatformRules = {
  maxLength: THREADS_CAPTION_LIMIT,
  media: {
    requiresVideo: false,
    requiresImage: false,
    requiresEither: false,
    allowsMultipleImages: true,
    allowsMultipleVideos: true,
    maxImages: THREADS_CAROUSEL_LIMIT,
  },
  validate(input: ValidateInput): ValidationResult {
    const issue = threadsSegmentIssue(
      input.text,
      input.media.map((item) => item.mediaType)
    );
    return { valid: !issue, errors: issue ? [issue] : [] };
  },
};
