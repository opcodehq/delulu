/**
 * Isomorphic entry (`@delulu/connections`) — safe to import from Cloudflare
 * Workers (tRPC, OAuth callbacks, composer). Exposes meta / auth / rules /
 * settings / webhooks / queries + the token service. Does NOT export publishing
 * (axios/googleapis) — use `@delulu/connections/worker` for that.
 */

export {
  callbackRedirect,
  transferRequiredRedirect,
  withConnectionClient,
  withConnectionReturnTarget,
  withConnectionSuccess,
} from "./callback-response";
export * from "./errors";
export { blueskyMetadata } from "./platforms/bluesky/constants";
export { blueskySignedState } from "./platforms/bluesky/oauth";
export { resolveBlueskyPost } from "./platforms/bluesky/reference";
export { connectFacebookPage } from "./platforms/facebook/auth";
export { GRAPH_VERSION as FACEBOOK_GRAPH_VERSION } from "./platforms/facebook/constants";
export {
  connectFacebookTarget,
  type FacebookPageChoice,
  listStoredFacebookPages,
} from "./platforms/facebook/pages";
export { facebookPermalink } from "./platforms/facebook/permalink";
export {
  type SignerCredentials,
  signerCredentials,
  verifyFarcasterSigner,
} from "./platforms/farcaster/auth";
export { castHash, castPermalink } from "./platforms/farcaster/cast";
export { API_BASE as FARCASTER_API_BASE } from "./platforms/farcaster/constants";
export {
  connectGoogleBusinessLocation,
  type GoogleBusinessLocation,
  listStoredGoogleBusinessLocations,
} from "./platforms/google-business/locations";
export {
  GOOGLE_AUTHORIZE_URL,
  GOOGLE_TOKEN_URL,
} from "./platforms/google-oauth";
export { linkedinHeaders } from "./platforms/linkedin/constants";
export {
  connectLinkedInTarget,
  discoverLinkedInOrganizations,
  type LinkedInTarget,
  listStoredLinkedInTargets,
} from "./platforms/linkedin/targets";
export { pinterestDestinations } from "./platforms/pinterest/destinations";
export type { TikTokCreatorInfo } from "./platforms/tiktok/queries";
export { youtubeCategories } from "./platforms/youtube/categories";
export { verifyPrivateYouTubeVideo } from "./platforms/youtube/verification";
export {
  connectionRegistry,
  getAllCharacterLimits,
  getAllMediaRules,
  getConnection,
  listConnections,
  listPublishable,
} from "./registry";
export {
  ConnectionStore,
  type SocialProviderTokens,
  type SocialProviderUpdate,
} from "./services/connection-store";
export { ensureFreshToken } from "./services/token-service";
export * from "./types";
