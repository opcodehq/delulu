import { Effect } from "effect";
import {
  apiError,
  type ConnectionError,
  networkError,
  tokenExpired,
} from "../errors";
import type { TokenRefreshResult } from "../types";

/** Google OAuth endpoints shared by every Google-hosted destination. */
export const GOOGLE_AUTHORIZE_URL =
  "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const TOKEN_TIMEOUT_MS = 15_000;

export interface GoogleTokenResponse {
  readonly access_token: string;
  readonly refresh_token?: string;
  readonly expires_in: number;
  readonly scope: string;
  readonly token_type: string;
}

const googleClient = () => ({
  clientId: process.env.GOOGLE_CLIENT_ID ?? "",
  clientSecret: process.env.GOOGLE_CLIENT_SECRET ?? "",
});

/** Offline consent so the grant yields a refresh token for scheduled posts. */
export const googleAuthorizeUrl = (input: {
  readonly callbackUrl: string;
  readonly scopes: readonly string[];
  readonly state: string;
}): string =>
  `${GOOGLE_AUTHORIZE_URL}?${new URLSearchParams({
    client_id: googleClient().clientId,
    redirect_uri: input.callbackUrl,
    response_type: "code",
    scope: input.scopes.join(" "),
    access_type: "offline",
    prompt: "consent",
    state: input.state,
  })}`;

export const hasGoogleScopes = (
  granted: string | undefined,
  required: readonly string[]
): boolean => {
  if (typeof granted !== "string") {
    return false;
  }
  const scopes = new Set(granted.split(" "));
  return required.every((scope) => scopes.has(scope));
};

/** Exchange an authorization code; `null` means Google refused the code. */
export const exchangeGoogleCode = async (input: {
  readonly code: string;
  readonly callbackUrl: string;
}): Promise<GoogleTokenResponse | null> => {
  const client = googleClient();
  const response = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    redirect: "manual",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: client.clientId,
      client_secret: client.clientSecret,
      code: input.code,
      grant_type: "authorization_code",
      redirect_uri: input.callbackUrl,
    }),
    signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
  });
  if (!response.ok) {
    await response.body?.cancel();
    return null;
  }
  const token = (await response.json()) as Partial<GoogleTokenResponse>;
  return typeof token.access_token === "string" &&
    token.access_token.trim().length > 0 &&
    typeof token.expires_in === "number" &&
    Number.isSafeInteger(token.expires_in) &&
    token.expires_in > 0
    ? (token as GoogleTokenResponse)
    : null;
};

/**
 * Refresh an hourly Google access token. A refused grant means the user must
 * reconnect; transport failures and provider outages stay retryable.
 */
export const refreshGoogleAccessToken = (
  provider: string,
  refreshToken: string
): Effect.Effect<TokenRefreshResult, ConnectionError> =>
  Effect.gen(function* () {
    const client = googleClient();
    const response = yield* Effect.tryPromise({
      try: (signal) =>
        fetch(GOOGLE_TOKEN_URL, {
          method: "POST",
          redirect: "manual",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            grant_type: "refresh_token",
            refresh_token: refreshToken,
            client_id: client.clientId,
            client_secret: client.clientSecret,
          }),
          signal: AbortSignal.any([
            signal,
            AbortSignal.timeout(TOKEN_TIMEOUT_MS),
          ]),
        }),
      catch: () => networkError(provider, "token refresh"),
    });
    if (!response.ok) {
      yield* Effect.promise(async () => {
        await response.body?.cancel();
      });
      return yield* Effect.fail(
        response.status === 400 || response.status === 401
          ? tokenExpired(
              provider,
              "Access was revoked or expired; reconnect the account"
            )
          : apiError(provider, response.status)
      );
    }
    const data = yield* Effect.tryPromise({
      try: () =>
        response.json() as Promise<{
          access_token?: string;
          refresh_token?: string;
          expires_in?: number;
        }>,
      catch: () => networkError(provider, "token refresh response"),
    });
    if (!data.access_token) {
      return yield* Effect.fail(
        tokenExpired(provider, "Google returned no access token")
      );
    }
    return {
      accessToken: data.access_token,
      // Google normally keeps the original refresh token on refresh.
      refreshToken: data.refresh_token ?? refreshToken,
      expiresIn: Date.now() + (data.expires_in ?? 3600) * 1000,
    } satisfies TokenRefreshResult;
  });
