import { instagramPostIssues } from "@delulu/core/publishing/instagram";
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
  const errors = instagramPostIssues(
    text,
    media.map((item) => item.mediaType)
  );
  const items = media.filter(
    (m): m is InstagramMedia =>
      (m.mediaType === "IMAGE" || m.mediaType === "VIDEO") && !!m.url?.trim()
  );
  if (media.some((item) => !item.url?.trim())) {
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
