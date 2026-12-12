import type {
  PlatformRules,
  ValidateInput,
  ValidationResult,
} from "../../types";
import { CAST_LIMIT, MAX_IMAGES } from "./constants";

export const farcasterRules: PlatformRules = {
  maxLength: CAST_LIMIT,
  media: {
    requiresVideo: false,
    requiresImage: false,
    requiresEither: false,
    allowsMultipleImages: true,
    allowsMultipleVideos: false,
    maxImages: MAX_IMAGES,
  },
  validate(input: ValidateInput): ValidationResult {
    const errors: string[] = [];

    if (new TextEncoder().encode(input.text).length > CAST_LIMIT) {
      errors.push(`Cast exceeds Farcaster's ${CAST_LIMIT} byte limit`);
    }

    if (!(input.text.trim() || input.media.length)) {
      errors.push("Provide text or an image");
    }
    if (
      input.media.some(
        (m) =>
          m.mediaType !== "IMAGE" ||
          !m.url ||
          !URL.canParse(m.url) ||
          new URL(m.url).protocol !== "https:"
      )
    ) {
      errors.push("Farcaster requires HTTPS image embeds");
    }
    if (input.media.length > MAX_IMAGES) {
      errors.push(`Farcaster supports at most ${MAX_IMAGES} images`);
    }

    return { valid: errors.length === 0, errors };
  },
};
