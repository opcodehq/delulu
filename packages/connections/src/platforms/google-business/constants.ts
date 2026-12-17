export const PROVIDER = "Google Business Profile";

/**
 * Pinned API surfaces. Local posts are only served by the v4 API; account and
 * location discovery moved to the per-domain v1 APIs.
 */
export const LOCAL_POSTS_API = "https://mybusiness.googleapis.com/v4";
export const ACCOUNT_MANAGEMENT_API =
  "https://mybusinessaccountmanagement.googleapis.com/v1";
export const BUSINESS_INFORMATION_API =
  "https://mybusinessbusinessinformation.googleapis.com/v1";

/** The single business-management grant covers discovery and publishing. */
export const BUSINESS_MANAGE_SCOPE =
  "https://www.googleapis.com/auth/business.manage";
export const SCOPES = [BUSINESS_MANAGE_SCOPE];

export { GOOGLE_BUSINESS_MAX_IMAGES as MAX_IMAGES } from "@delulu/core/publishing/google-business";
