import {
  YOUTUBE_DESCRIPTION_LIMIT,
  youtubeContentIssue,
} from "@delulu/core/publishing/youtube";
import type {
  PlatformRules,
  ValidateInput,
  ValidationResult,
} from "../../types";

// A thumbnail belongs to the video and never counts as another attachment.
export const youtubeRules: PlatformRules = {
  maxLength: YOUTUBE_DESCRIPTION_LIMIT,
  media: {
    requiresVideo: true,
    requiresImage: false,
    requiresEither: false,
    allowsMultipleImages: false,
    allowsMultipleVideos: false,
  },
  validate(input: ValidateInput): ValidationResult {
    const issue = youtubeContentIssue([input], (item) =>
      item.url?.trim() ? item.mediaType : undefined
    );
    return { valid: !issue, errors: issue ? [issue] : [] };
  },
};
