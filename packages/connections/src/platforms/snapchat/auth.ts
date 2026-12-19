import { Effect } from "effect";
import { z } from "zod";
import {
  callbackRedirect,
  transferRequiredRedirect,
} from "../../callback-response";
import { networkError, tokenExpired } from "../../errors";
import type { PlatformAuth } from "../../types";

export const api = "https://businessapi.snapchat.com";
const oauth = "https://accounts.snapchat.com/login/oauth2";
const scope = "snapchat-profile-api";
const config = () => {
  const client_id = process.env.SNAPCHAT_CLIENT_ID?.trim();
  const client_secret = process.env.SNAPCHAT_CLIENT_SECRET?.trim();
  const redirect_uri = process.env.SNAPCHAT_CALLBACK_URL?.trim();
  if (
    !(client_id && client_secret && redirect_uri) ||
    new URL(redirect_uri).protocol !== "https:"
  ) {
    throw new Error("Configure Snapchat Public Profile OAuth");
  }
  return { client_id, client_secret, redirect_uri };
};
const tokenSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  expires_in: z.number().int().positive(),
  token_type: z.literal("Bearer"),
  scope: z.literal(scope),
});
const profileSchema = z.object({
  request_status: z.literal("SUCCESS"),
  public_profile: z.object({
    id: z.string().uuid(),
    display_name: z.string().min(1),
    snap_user_name: z.string().optional(),
  }),
});
async function exchange(grant: { code: string } | { refresh_token: string }) {
  const { client_id, client_secret, redirect_uri } = config();
  const body = new URLSearchParams({
    client_id,
    client_secret,
    ...grant,
    ...("code" in grant
      ? { grant_type: "authorization_code", redirect_uri }
      : { grant_type: "refresh_token" }),
  });
  const response = await fetch(oauth + "/access_token", {
    method: "POST",
    body,
    redirect: "manual",
    signal: AbortSignal.timeout(10_000),
  });
  if ([400, 401, 403].includes(response.status)) {
    return null;
  }
  if (!response.ok) {
    throw new Error("Token service unavailable");
  }
  const token = tokenSchema.safeParse(await response.json());
  if (!token.success) {
    return null;
  }
  return {
    accessToken: token.data.access_token,
    refreshToken: token.data.refresh_token,
    expiresIn: Date.now() + token.data.expires_in * 1000,
  };
}
export async function myProfile(token: string) {
  const response = await fetch(api + "/v1/public_profiles/my_profile", {
    headers: { Authorization: "Bearer " + token },
    redirect: "manual",
    signal: AbortSignal.timeout(10_000),
  });
  if ([401, 403].includes(response.status)) {
    return null;
  }
  if (!response.ok) {
    throw new Error("Profile unavailable");
  }
  return profileSchema.parse(await response.json()).public_profile;
}
export const snapchatAuth: PlatformAuth = {
  scopes: [scope],
  isMultiStep: false,
  getConnectUrl(ctx) {
    if (!ctx?.state) {
      throw new Error("Missing Snapchat state");
    }
    const { client_id, redirect_uri } = config();
    return (
      oauth +
      "/authorize?" +
      new URLSearchParams({
        response_type: "code",
        client_id,
        redirect_uri,
        scope,
        state: ctx.state,
      })
    );
  },
  async handleCallback(ctx) {
    const fail = (reason: string) =>
      callbackRedirect("/socials?provider=snapchat&error=" + reason);
    if (ctx.error || !ctx.code || !ctx.state) {
      return fail(
        ctx.error === "access_denied" ? "user_denied" : "invalid_request"
      );
    }
    try {
      const token = await exchange({ code: ctx.code });
      if (!token) {
        return fail("token_invalid");
      }
      const profile = await myProfile(token.accessToken);
      if (!profile) {
        return fail("user_fetch_failed");
      }
      const username = profile.snap_user_name || profile.display_name;
      const result = await ctx.upsert({
        ...token,
        socialType: "SNAPCHAT",
        profileId: profile.id,
        username,
        fullName: profile.display_name,
      });
      if (result.status === "transfer_required") {
        return transferRequiredRedirect({ platform: "snapchat", ...result });
      }
      ctx.onConnected?.({ provider: "snapchat", username });
      return callbackRedirect("/socials?success=true&provider=snapchat");
    } catch {
      return fail("server_error");
    }
  },
  refreshToken: ({ refreshToken }) =>
    Effect.tryPromise({
      try: () => exchange({ refresh_token: refreshToken }),
      catch: () => networkError("Snapchat", "token refresh"),
    }).pipe(
      Effect.flatMap((token) =>
        token ? Effect.succeed(token) : Effect.fail(tokenExpired("Snapchat"))
      )
    ),
};
