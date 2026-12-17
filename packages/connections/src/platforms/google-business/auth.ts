import type { Effect } from "effect";
import { nanoid } from "nanoid";
import { callbackRedirect } from "../../callback-response";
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
import { PROVIDER, SCOPES } from "./constants";
import {
  discoverGoogleBusinessLocations,
  GoogleBusinessDiscoveryError,
  storeGoogleBusinessLocations,
} from "./locations";

const callbackUrl = () => process.env.GOOGLE_BUSINESS_CALLBACK_URL ?? "";

const failure = (error: string, code: string) =>
  callbackRedirect(
    `/socials?error=${error}&code=GOOGLE_BUSINESS_${code}&provider=GOOGLE_BUSINESS`
  );

export const googleBusinessAuth: PlatformAuth = {
  scopes: SCOPES,
  isMultiStep: true,

  getConnectUrl(ctx?: ConnectContext): string {
    return googleAuthorizeUrl({
      callbackUrl: callbackUrl(),
      scopes: SCOPES,
      state: ctx?.state ?? nanoid(),
    });
  },

  /**
   * Exchanges the code, requires the business-management grant and offline
   * access, then discovers manageable locations into an encrypted, short-lived
   * selection. The chosen location is connected by
   * `connectGoogleBusinessLocation`.
   */
  async handleCallback(ctx: CallbackContext): Promise<Response> {
    if (ctx.error) {
      return failure(
        ctx.error === "access_denied" ? "user_cancelled" : "auth_failed",
        "001"
      );
    }
    if (!ctx.code) {
      return callbackRedirect(
        "/socials?error=invalid_request&code=PARAM_001&provider=GOOGLE_BUSINESS"
      );
    }
    try {
      const token = await exchangeGoogleCode({
        code: ctx.code,
        callbackUrl: callbackUrl(),
      });
      if (!token) {
        return failure("google_business_auth_failed", "002");
      }
      if (!hasGoogleScopes(token.scope, SCOPES)) {
        return failure("google_business_insufficient_permissions", "003");
      }
      // Scheduled posts outlive the hourly access token.
      if (
        typeof token.refresh_token !== "string" ||
        !token.refresh_token.trim()
      ) {
        return failure("google_business_offline_access_missing", "004");
      }
      let locations: Awaited<
        ReturnType<typeof discoverGoogleBusinessLocations>
      >;
      try {
        locations = await discoverGoogleBusinessLocations(token.access_token);
      } catch (cause) {
        const status =
          cause instanceof GoogleBusinessDiscoveryError ? cause.status : 0;
        console.error(`${PROVIDER} location discovery failed (${status})`);
        // 403 and 429 are what an unapproved API project (0 QPM) returns.
        return status === 403 || status === 429
          ? failure("google_business_api_unavailable", "005")
          : failure("google_business_locations_failed", "006");
      }
      if (locations.length === 0) {
        return failure("google_business_no_locations", "007");
      }
      if (!(ctx.tokenCipher && ctx.state)) {
        throw new Error("Business Profile selection encryption is unavailable");
      }
      const selectionId = await storeGoogleBusinessLocations({
        cipher: ctx.tokenCipher,
        state: ctx.state,
        userId: ctx.userId,
        temporaryStore: ctx.temporaryStore,
        targets: {
          accessToken: token.access_token,
          refreshToken: token.refresh_token,
          expiresIn: Date.now() + token.expires_in * 1000,
          locations,
        },
      });
      return callbackRedirect(
        `/google-business-location-select?selection=${encodeURIComponent(selectionId)}&state=${encodeURIComponent(ctx.state)}`
      );
    } catch {
      console.error(`${PROVIDER} callback failed`);
      return failure("internal_error", "500");
    }
  },

  refreshToken({
    refreshToken,
  }): Effect.Effect<TokenRefreshResult, ConnectionError> {
    return refreshGoogleAccessToken(PROVIDER, refreshToken);
  },
};
