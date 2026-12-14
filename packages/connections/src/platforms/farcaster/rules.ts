import { CAST_IMAGE_LIMIT, castIssue } from "@delulu/core/publishing/farcaster";
import type {
  PlatformRules,
  ValidateInput,
  ValidationResult,
} from "../../types";

export const farcasterRules: PlatformRules = {
  maxLength: undefined,
  media: {
    requiresVideo: false,
    requiresImage: false,
    requiresEither: false,
    allowsMultipleImages: true,
    allowsMultipleVideos: false,
    maxImages: CAST_IMAGE_LIMIT,
  },
  validate(input: ValidateInput): ValidationResult {
    const issue = castIssue(input.text, input.media);
    return { valid: !issue, errors: issue ? [issue] : [] };
  },
};
