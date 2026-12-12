import { getValidMediaUrls } from "@delulu/core/publishing/post";
import type {
  PlatformRules,
  ValidateInput,
  ValidationResult,
} from "../../types";
import { CAPTION_LIMIT, MAX_CAROUSEL_IMAGES } from "./constants";

/** Threads supports text, a single media item, or up to 20 mixed carousel items. */
export const threadsRules: PlatformRules = {
  maxLength: CAPTION_LIMIT,
  media: {
    requiresVideo: false,
    requiresImage: false,
    requiresEither: false,
    allowsMultipleImages: true,
    allowsMultipleVideos: true,
    maxImages: MAX_CAROUSEL_IMAGES,
  },
  validate(input: ValidateInput): ValidationResult {
    const errors: string[] = [];

    if (input.text.length > CAPTION_LIMIT) {
      errors.push(`Text exceeds Threads' ${CAPTION_LIMIT} character limit`);
    }

    const valid = getValidMediaUrls(input.media);
    if (valid.some((item) => item.mediaType === "DOCUMENT")) {
      errors.push("Threads does not support documents");
    }
    if (valid.length > MAX_CAROUSEL_IMAGES) {
      errors.push(
        `Threads supports at most ${MAX_CAROUSEL_IMAGES} media items`
      );
    }

    return { valid: errors.length === 0, errors };
  },
};
