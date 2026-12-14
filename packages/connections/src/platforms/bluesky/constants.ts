import type { OAuthClientMetadataInput } from "@atproto/oauth-client";
/** Provider label used in errors + post-URL construction. */
export const PROVIDER = "Bluesky";

export {
  BLUESKY_CHARACTER_LIMIT as CHARACTER_LIMIT,
  BLUESKY_MAX_IMAGES as MAX_IMAGES,
} from "@delulu/core/publishing/bluesky";

export const BLUESKY_HOST = "https://bsky.social";
export const scopes = [
  "atproto",
  "repo:app.bsky.feed.post?action=create",
  "blob:image/*",
  "blob:video/mp4",
];

export function blueskyMetadata(origin = process.env.BLUESKY_API_ORIGIN) {
  if (!origin?.startsWith("https://") || new URL(origin).origin !== origin) {
    throw new Error(
      "Configure BLUESKY_API_ORIGIN with the public HTTPS API origin"
    );
  }
  return {
    client_id: origin + "/oauth/bluesky-client.json",
    client_name: "Delulu",
    application_type: "web",
    redirect_uris: [origin + "/v1/connections/callback/bluesky"],
    scope: scopes.join(" "),
    response_types: ["code"],
    grant_types: ["authorization_code", "refresh_token"],
    token_endpoint_auth_method: "none",
    dpop_bound_access_tokens: true,
  } satisfies OAuthClientMetadataInput;
}
