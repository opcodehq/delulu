/** Graph API version for auth + read queries (matches the prior provider). */
export const GRAPH_VERSION = "v23.0";

/**
 * Trial Reel publishing is documented on the current v26 publishing contract.
 * Keep this separate from auth/read traffic so enabling the feature does not
 * silently change unrelated Instagram API behaviour.
 */
export const PUBLISH_GRAPH_VERSION = "v26.0";

/**
 * Webhook subscribe stays on v24.0 to preserve the exact behaviour of the
 * current callback route (subscribed_apps for comments,messages). Kept separate
 * from GRAPH_VERSION intentionally — see spec correction B6.
 */
export const WEBHOOK_VERSION = "v24.0";

export const PROVIDER = "Instagram";
export {
  INSTAGRAM_CAPTION_LIMIT as CAPTION_LIMIT,
  INSTAGRAM_MAX_ITEMS as MAX_CAROUSEL_ITEMS,
} from "@delulu/core/publishing/instagram";
