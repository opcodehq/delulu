import type { MediaType } from "@delulu/core/publishing/post";
import type {
  PlatformRules,
  ValidateInput,
  ValidationResult,
} from "../../types";
import { CAPTION_LIMIT, MAX_CAROUSEL_ITEMS } from "./constants";

export type InstagramMedia = MediaType & {
  url: string;
  mediaType: "IMAGE" | "VIDEO";
};

export function validateInstagram({ text, media }: ValidateInput) {
  const errors: string[] = [];
  if (text.length > CAPTION_LIMIT) {
    errors.push(`Caption exceeds Instagram's ${CAPTION_LIMIT} character limit`);
  }
  if (!media.length) {
    errors.push("Instagram requires at least one image or video");
  }
  if (media.length > MAX_CAROUSEL_ITEMS) {
    errors.push(
      `Instagram supports at most ${MAX_CAROUSEL_ITEMS} images and videos combined`
    );
  }
  const items = media.filter(
    (m): m is InstagramMedia =>
      (m.mediaType === "IMAGE" || m.mediaType === "VIDEO") && !!m.url?.trim()
  );
  if (items.length !== media.length) {
    errors.push(
      "Every Instagram attachment must be an image or video with a URL"
    );
  }
  return { items, errors };
}

export const instagramRules: PlatformRules = {
  maxLength: CAPTION_LIMIT,
  media: {
    requiresVideo: false,
    requiresImage: false,
    requiresEither: true,
    allowsMultipleImages: true,
    allowsMultipleVideos: true,
    maxImages: MAX_CAROUSEL_ITEMS,
  },
  validate(input: ValidateInput): ValidationResult {
    const { errors } = validateInstagram(input);
    return { valid: errors.length === 0, errors };
  },
};
