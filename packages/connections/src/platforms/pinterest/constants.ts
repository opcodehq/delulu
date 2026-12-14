/** Pinterest API v5 base — matches the prior provider + callback route. */
export const API_BASE = "https://api.pinterest.com/v5";

export const PROVIDER = "Pinterest";

export {
  PINTEREST_DESCRIPTION_LIMIT as DESCRIPTION_LIMIT,
  PINTEREST_TITLE_LIMIT as TITLE_LIMIT,
} from "@delulu/core/publishing/pin-content";

/** Image count limit — PINTEREST slice of PLATFORM_IMAGE_LIMITS. */
export const MAX_IMAGES = 1;
