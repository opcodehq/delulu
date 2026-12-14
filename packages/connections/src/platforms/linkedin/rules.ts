import {
  LINKEDIN_CHARACTER_LIMIT,
  LINKEDIN_MAX_IMAGES,
  linkedInCommentaryIssue,
  linkedInMediaIssue,
} from "@delulu/core/publishing/linkedin";
import type {
  PlatformRules,
  ValidateInput,
  ValidationResult,
} from "../../types";

/**
 * LinkedIn rules — the LINKEDIN slice of the old `platform-rules.ts`, plus the
 * publish-time mutual-exclusion the provider enforced by branching on media
 * type. A post is one of: up to 20 images (multi-image), a single video, or a
 * single document — the three are mutually exclusive.
 */
export const linkedinRules: PlatformRules = {
  maxLength: LINKEDIN_CHARACTER_LIMIT,
  media: {
    requiresVideo: false,
    requiresImage: false,
    requiresEither: false,
    allowsMultipleImages: true,
    allowsMultipleVideos: false,
    maxImages: LINKEDIN_MAX_IMAGES,
  },
  validate(input: ValidateInput): ValidationResult {
    const errors: string[] = [];

    const commentary = linkedInCommentaryIssue(input.text);
    if (commentary) {
      errors.push(commentary);
    }
    const issue = linkedInMediaIssue(input.media);
    if (issue) {
      errors.push(issue);
    }

    return { valid: errors.length === 0, errors };
  },
};
