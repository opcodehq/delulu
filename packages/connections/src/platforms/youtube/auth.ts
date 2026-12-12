import type { Effect } from "effect";
import { nanoid } from "nanoid";
import {
  callbackRedirect,
  transferRequiredRedirect,
} from "../../callback-response";
import type { ConnectionError } from "../../errors";
import type {
  CallbackContext,
  ConnectContext,
  PlatformAuth,
  TokenRefreshResult,
} from "../../types";
import {
  exchangeGoogleCode,
  googleAuthorizeUrl,
  hasGoogleScopes,
  refreshGoogleAccessToken,
} from "../google-oauth";
import { hasOfflineAccess } from "../video-consent";
import { ANALYTICS_SCOPE, SCOPES } from "./constants";

/**
 * Google/YouTube OAuth env. Read directly from `process.env` (connections
 * `env.ts` only carries Instagram keys and must not be edited here).
 */
/** Strips the leading "@" YouTube prefixes onto channel handles. */
const YT_HANDLE_PREFIX = /^@+/;
const WHITESPACE = /\s+/g;

const ytEnv = () => ({
  callbackUrl: process.env.YOUTUBE_CALLBACK_URL ?? "",
});

const fetchTimeout = (url: string, init?: RequestInit, timeoutMs = 15_000) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(url, { ...init, signal: controller.signal }).finally(() =>
    clearTimeout(timer)
  );
};

interface YouTubeChannelResponse {
  items: Array<{
    id: string;
    snippet: {
      title: string;
      description: string;
      customUrl?: string;
      thumbnails: {
        default: { url: string };
        medium: { url: string };
        high: { url: string };
      };
    };
  }>;
}

export const youtubeAuth: PlatformAuth = {
  scopes: SCOPES,
  isMultiStep: false,

  getConnectUrl(ctx?: ConnectContext): string {
    return googleAuthorizeUrl({
      callbackUrl: ytEnv().callbackUrl,
      scopes: ctx?.includeInsights ? [...SCOPES, ANALYTICS_SCOPE] : SCOPES,
      state: ctx?.state ?? nanoid(),
    });
  },

  /**
   * OAuth callback. Ported from `app/api/callback/youtube/route.ts`. The thin
   * The API verifies state and supplies persistence through `CallbackContext`;
   * everything else (code exchange, scope validation, channel
   * fetch, upsert) lives here. Redirect Locations + error codes are preserved
   * byte-for-byte from the old route.
   */
  async handleCallback(ctx: CallbackContext): Promise<Response> {
    const { code, error } = ctx;
    const e = ytEnv();

    // Handle user denying access
    if (error === "access_denied") {
      return callbackRedirect(
        "/socials?error=user_cancelled&code=YOUTUBE_001&provider=YOUTUBE"
      );
    }

    if (!code) {
      return callbackRedirect(
        "/socials?error=invalid_request&code=PARAM_001&provider=YOUTUBE"
      );
    }

    try {
      const tokenData = await exchangeGoogleCode({
        code,
        callbackUrl: e.callbackUrl,
      });
      if (!(tokenData && hasOfflineAccess(tokenData))) {
        console.error("YouTube token exchange failed");
        return callbackRedirect(
          "/socials?error=youtube_auth_failed&code=YOUTUBE_002&provider=YOUTUBE"
        );
      }

      // Check if user granted all required permissions
      if (!hasGoogleScopes(tokenData.scope, SCOPES)) {
        return callbackRedirect(
          "/socials?error=youtube_insufficient_permissions&code=YOUTUBE_003&provider=YOUTUBE"
        );
      }

      // Get YouTube channel information
      const channelResponse = await fetchTimeout(
        "https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true",
        { headers: { Authorization: `Bearer ${tokenData.access_token}` } }
      );

      if (!channelResponse.ok) {
        return callbackRedirect(
          "/socials?error=youtube_user_fetch_failed&code=YOUTUBE_005&provider=YOUTUBE"
        );
      }

      const channelData =
        (await channelResponse.json()) as YouTubeChannelResponse;

      // Check if user has a YouTube channel
      if (!channelData.items?.[0]?.id?.trim()) {
        return callbackRedirect(
          "/socials?error=youtube_no_channel&code=YOUTUBE_006&provider=YOUTUBE"
        );
      }

      const channel = channelData.items[0];
      // YouTube's `customUrl` already carries a leading "@" (e.g. "@delulu").
      // Store the bare handle so the UI's single "@" prefix doesn't render "@@".
      const channelUsername =
        channel.snippet.customUrl?.replace(YT_HANDLE_PREFIX, "") ||
        channel.snippet.title.replace(WHITESPACE, "").toLowerCase();

      // Store the YouTube connection (per-call client carrying the user's token)
      const connection = {
        socialType: "YOUTUBE",
        accessToken: tokenData.access_token,
        refreshToken: tokenData.refresh_token || "",
        expiresIn: Date.now() + tokenData.expires_in * 1000,
        profileId: channel.id,
        metadata: {
          youtubeAnalytics: hasGoogleScopes(tokenData.scope, [ANALYTICS_SCOPE]),
        },
        username: channelUsername,
        fullName: channel.snippet.title,
        profileImage:
          channel.snippet.thumbnails?.high?.url ||
          channel.snippet.thumbnails?.medium?.url ||
          channel.snippet.thumbnails?.default?.url ||
          "",
      } as const;
      const result = await ctx.upsert(connection);

      // Handle different response statuses
      if (result.status === "transfer_required") {
        return transferRequiredRedirect({ platform: "youtube", ...result });
      }

      ctx.onConnected?.({ provider: "youtube", username: channelUsername });
      return callbackRedirect("/socials");
    } catch (err) {
      console.error("YouTube callback error:", err);
      return callbackRedirect(
        "/socials?error=internal_error&code=YOUTUBE_500&provider=YOUTUBE"
      );
    }
  },

  refreshToken({
    refreshToken,
  }): Effect.Effect<TokenRefreshResult, ConnectionError> {
    return refreshGoogleAccessToken("YouTube", refreshToken);
  },
};
