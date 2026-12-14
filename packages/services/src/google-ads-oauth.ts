import { GOOGLE_AUTHORIZE_URL, GOOGLE_TOKEN_URL } from "@delulu/connections";
import { googleAdsScopes } from "@delulu/contracts/google-advertising";
import { Clock, Effect, Redacted, Schema } from "effect";
import { advertisingJson } from "./advertising-http";
import { randomTokenBase64Url } from "./crypto";
import { googleAdsFailure } from "./google-ads";
import { deriveChallengeS256 } from "./pkce";

export interface GoogleAdsApp {
  readonly clientId: string;
  readonly clientSecret: Redacted.Redacted<string>;
  readonly developerToken: Redacted.Redacted<string>;
  readonly redirectUri: string;
}
export interface GoogleAdsRefresh {
  readonly refreshToken: Redacted.Redacted<string>;
  readonly refreshExpiresAt: number | null;
}

const token = Schema.String.check(Schema.isPattern(/^[!-~]{1,4096}$/));
const seconds = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: 2_147_483_647 })
);
const issued = Schema.Struct({
  access_token: token,
  token_type: Schema.Literal("Bearer"),
  expires_in: seconds,
  scope: Schema.optional(Schema.String),
  refresh_token: Schema.optional(token),
  refresh_token_expires_in: Schema.optional(seconds),
});

export function validGoogleAdsApp(app: GoogleAdsApp) {
  const uri = URL.parse(app.redirectUri);
  return (
    uri?.protocol === "https:" &&
    !uri.username &&
    !uri.password &&
    !uri.hash &&
    !uri.search &&
    uri.href === app.redirectUri &&
    Schema.is(token)(app.clientId) &&
    Schema.is(token)(Redacted.value(app.clientSecret)) &&
    Schema.is(token)(Redacted.value(app.developerToken))
  );
}

export const googleAdsConsent = Effect.fn("GoogleAds.consent")(function* (
  app: GoogleAdsApp,
  measurement = false
) {
  if (!validGoogleAdsApp(app)) {
    return yield* googleAdsFailure("invalid");
  }
  const verifier = randomTokenBase64Url();
  const state = randomTokenBase64Url();
  const challenge = yield* Effect.promise(() => deriveChallengeS256(verifier));
  const url = new URL(GOOGLE_AUTHORIZE_URL);
  url.search = new URLSearchParams({
    client_id: app.clientId,
    redirect_uri: app.redirectUri,
    response_type: "code",
    scope: googleAdsScopes(measurement).join(" "),
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "false",
  }).toString();
  return {
    authorizationUrl: url.href,
    state,
    verifier: Redacted.make(verifier),
  };
});

type Grant =
  | { code: string; verifier: Redacted.Redacted<string> }
  | GoogleAdsRefresh;

export const issueGoogleAdsToken = Effect.fn("GoogleAds.issue")(function* (
  app: GoogleAdsApp,
  grant: Grant & { measurement?: boolean }
) {
  if (!validGoogleAdsApp(app)) {
    return yield* googleAdsFailure("invalid");
  }
  const now = yield* Clock.currentTimeMillis;
  const body = new URLSearchParams({
    client_id: app.clientId,
    client_secret: Redacted.value(app.clientSecret),
  });
  if ("code" in grant) {
    if (!Schema.is(token)(grant.code)) {
      return yield* googleAdsFailure("invalid");
    }
    body.set("grant_type", "authorization_code");
    body.set("code", grant.code);
    body.set("redirect_uri", app.redirectUri);
    body.set("code_verifier", Redacted.value(grant.verifier));
  } else {
    if (grant.refreshExpiresAt !== null && grant.refreshExpiresAt <= now) {
      return yield* googleAdsFailure("denied");
    }
    body.set("grant_type", "refresh_token");
    body.set("refresh_token", Redacted.value(grant.refreshToken));
  }
  const response = yield* advertisingJson(
    new URL(GOOGLE_TOKEN_URL),
    {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
    },
    issued,
    64 * 1024,
    "denied"
  ).pipe(Effect.mapError(googleAdsFailure));
  // A refresh may omit the unchanged scope and refresh token.
  const measurement = grant.measurement === true;
  const requested = googleAdsScopes(measurement);
  const returned = response.scope?.split(" ");
  if (
    returned
      ? returned.length !== requested.length ||
        !requested.every((item) => returned.includes(item))
      : "code" in grant
  ) {
    return yield* googleAdsFailure("denied");
  }
  const refreshToken = response.refresh_token
    ? Redacted.make(response.refresh_token)
    : "refreshToken" in grant
      ? grant.refreshToken
      : null;
  if (!refreshToken) {
    return yield* googleAdsFailure("denied");
  }
  const previous = "refreshExpiresAt" in grant ? grant.refreshExpiresAt : null;
  const deadline = response.refresh_token_expires_in
    ? now + response.refresh_token_expires_in * 1000
    : null;
  const refreshExpiresAt =
    previous !== null && deadline !== null
      ? Math.min(previous, deadline)
      : (previous ?? deadline);
  const accessExpiresAt = Math.min(
    now + response.expires_in * 1000,
    refreshExpiresAt ?? Number.POSITIVE_INFINITY
  );
  if (accessExpiresAt <= (yield* Clock.currentTimeMillis)) {
    return yield* googleAdsFailure("denied");
  }
  return {
    measurement,
    accessToken: Redacted.make(response.access_token),
    accessExpiresAt,
    refreshToken,
    refreshExpiresAt,
  };
});
