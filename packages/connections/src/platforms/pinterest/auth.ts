import { Effect } from "effect";
import { nanoid } from "nanoid";
import {
  callbackRedirect,
  transferRequiredRedirect,
} from "../../callback-response";
import {
  apiError,
  type ConnectionError,
  fromUnknownHttp,
  tokenExpired,
} from "../../errors";
import type {
  CallbackContext,
  ConnectContext,
  PlatformAuth,
  TokenRefreshResult,
} from "../../types";
import { grantsScopes, hasOfflineAccess } from "../video-consent";
import { API_BASE, PROVIDER } from "./constants";

const pinterestEnv = () => ({
  clientId: process.env.PINTEREST_CLIENT_ID ?? "",
  clientSecret: process.env.PINTEREST_CLIENT_SECRET ?? "",
  callbackUrl: process.env.PINTEREST_CALLBACK_URL ?? "",
});

const scopes = ["user_accounts:read", "boards:read", "pins:read", "pins:write"];

interface PinterestTokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  scope?: string;
}

const requestToken = async (
  grant: { code: string } | { refresh_token: string }
) => {
  const { clientId, clientSecret, callbackUrl } = pinterestEnv();
  const response = await fetch(`${API_BASE}/oauth/token`, {
    method: "POST",
    redirect: "manual",
    signal: AbortSignal.timeout(8000),
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: `Basic ${btoa(`${clientId}:${clientSecret}`)}`,
    },
    body: new URLSearchParams({
      ...grant,
      continuous_refresh: "true",
      ...("code" in grant
        ? { grant_type: "authorization_code", redirect_uri: callbackUrl }
        : { grant_type: "refresh_token" }),
    }),
  });
  if (!response.ok) {
    await response.body?.cancel();
    if ([400, 401, 403].includes(response.status)) {
      throw tokenExpired(PROVIDER);
    }
    throw apiError(PROVIDER, response.status);
  }
  const token = (await response.json()) as PinterestTokenResponse;
  const refreshToken =
    token.refresh_token ??
    ("refresh_token" in grant ? grant.refresh_token : undefined);
  if (
    !hasOfflineAccess({ ...token, refresh_token: refreshToken }) ||
    (token.scope !== undefined && !grantsScopes(token.scope, scopes))
  ) {
    throw tokenExpired(
      PROVIDER,
      "Reconnect Pinterest to grant publishing and upload status access"
    );
  }
  return {
    accessToken: token.access_token,
    refreshToken,
    expiresIn: Date.now() + token.expires_in * 1000,
  };
};
interface PinterestUserResponse {
  username: string;
  profile_image: string;
}

export const pinterestAuth: PlatformAuth = {
  scopes,
  isMultiStep: false,

  getConnectUrl(ctx?: ConnectContext): string {
    const e = pinterestEnv();
    if (
      !(
        e.clientId.trim() &&
        e.clientSecret.trim() &&
        URL.canParse(e.callbackUrl)
      )
    ) {
      throw new Error("Pinterest authorization is not configured");
    }
    const callback = new URL(e.callbackUrl);
    if (
      callback.protocol !== "https:" ||
      callback.username ||
      callback.password ||
      callback.hash
    ) {
      throw new Error("Configure a public HTTPS Pinterest callback URL");
    }
    const params = new URLSearchParams({
      client_id: e.clientId,
      redirect_uri: e.callbackUrl,
      response_type: "code",
      scope: scopes.join(","),
      state: ctx?.state ?? nanoid(),
    });
    return `https://www.pinterest.com/oauth/?${params.toString()}`;
  },

  async handleCallback(ctx: CallbackContext): Promise<Response> {
    const { code, error } = ctx;
    if (error === "access_denied") {
      return callbackRedirect(
        "/socials?error=user_denied&code=PINTEREST_001&provider=pinterest"
      );
    }
    if (!code) {
      return callbackRedirect(
        "/socials?error=invalid_request&code=PARAM_001&provider=pinterest"
      );
    }

    try {
      const tokenData = await requestToken({ code });
      const userResponse = await fetch(`${API_BASE}/user_account`, {
        redirect: "manual",
        signal: AbortSignal.timeout(8000),
        headers: { Authorization: `Bearer ${tokenData.accessToken}` },
      });
      if (!userResponse.ok) {
        return callbackRedirect(
          "/socials?error=user_fetch_failed&code=PINTEREST_003&provider=pinterest"
        );
      }
      const user = (await userResponse.json()) as PinterestUserResponse;

      if (!user.username?.trim()) {
        return callbackRedirect(
          "/socials?error=user_fetch_failed&code=PINTEREST_003&provider=pinterest"
        );
      }
      const connection = {
        socialType: "PINTEREST",
        ...tokenData,
        profileId: user.username,
        username: user.username,
        fullName: user.username,
        profileImage: user.profile_image,
      } as const;
      const result = await ctx.upsert(connection);

      if (result.status === "transfer_required") {
        return transferRequiredRedirect({ platform: "pinterest", ...result });
      }
      ctx.onConnected?.({ provider: "pinterest", username: user.username });
      return callbackRedirect("/socials?success=true&provider=pinterest");
    } catch (err) {
      if (fromUnknownHttp(PROVIDER, err).code === "TOKEN_EXPIRED") {
        return callbackRedirect(
          "/socials?error=pinterest_access_required&code=PINTEREST_002&provider=pinterest"
        );
      }
      return callbackRedirect(
        "/socials?error=server_error&code=PINTEREST_500&provider=pinterest"
      );
    }
  },

  refreshToken({
    refreshToken,
  }): Effect.Effect<TokenRefreshResult, ConnectionError> {
    return Effect.tryPromise({
      try: () => requestToken({ refresh_token: refreshToken }),
      catch: (error) => fromUnknownHttp(PROVIDER, error),
    });
  },
};
