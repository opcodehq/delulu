import { getValidMediaUrls } from "@delulu/core/publishing/post";
import type {
  PlatformRules,
  ValidateInput,
  ValidationResult,
} from "../../types";
import { DESCRIPTION_LIMIT, MAX_IMAGES } from "./constants";

/** One image or one video per Pin. */
export const pinterestRules: PlatformRules = {
  maxLength: DESCRIPTION_LIMIT,
  media: {
    requiresVideo: false,
    requiresImage: false,
    requiresEither: true,
    allowsMultipleImages: false,
    allowsMultipleVideos: false,
    maxImages: MAX_IMAGES,
  },
  validate(input: ValidateInput): ValidationResult {
    const errors: string[] = [];

    if (input.text.length > DESCRIPTION_LIMIT) {
      errors.push(
        `Description exceeds Pinterest's ${DESCRIPTION_LIMIT} character limit`
      );
    }

    const valid = getValidMediaUrls(input.media);
    const media = valid[0];
    if (
      input.media.length !== 1 ||
      !media?.url?.trim() ||
      (media.mediaType !== "IMAGE" && media.mediaType !== "VIDEO")
    ) {
      errors.push("Pinterest requires exactly one image or video");
    }
    if (
      media?.thumbnailTimestamp !== undefined &&
      (!Number.isFinite(media.thumbnailTimestamp) ||
        media.thumbnailTimestamp < 0)
    ) {
      errors.push("Choose a valid cover frame");
    }
    return { valid: errors.length === 0, errors };
  },
};
