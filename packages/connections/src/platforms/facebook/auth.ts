import { makeTokenCipher } from "@delulu/core";
import {
  type FacebookPagesWithToken,
  FacebookPagesWithTokenSchema,
} from "@delulu/core/publishing/facebook";
import { Effect } from "effect";
import { nanoid } from "nanoid";
import { callbackRedirect } from "../../callback-response";
import type {
  CallbackContext,
  ConnectContext,
  PlatformAuth,
} from "../../types";
import { GRAPH_VERSION } from "./constants";
import { discoverFacebookPages, storeFacebookPages } from "./pages";

const fbEnv = () => ({
  clientId: process.env.FACEBOOK_CLIENT_ID ?? "",
  clientSecret: process.env.FACEBOOK_CLIENT_SECRET ?? "",
  callbackUrl: process.env.FACEBOOK_CALLBACK_URL ?? "",
});

const fetchTimeout = (url: string, init?: RequestInit, timeoutMs = 15_000) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(url, {
    ...init,
    redirect: "manual",
    signal: controller.signal,
  }).finally(() => clearTimeout(timer));
};

interface FacebookTokenResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
}
interface FacebookLongLivedTokenResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
}
const BASE_SCOPES = [
  "public_profile",
  "pages_show_list",
  "pages_manage_posts",
  "pages_read_engagement",
  "business_management",
  "publish_video",
];

export const facebookAuth: PlatformAuth = {
  scopes: BASE_SCOPES,
  isMultiStep: true,

  getConnectUrl(ctx?: ConnectContext): string {
    const e = fbEnv();
    const params = new URLSearchParams({
      client_id: e.clientId,
      redirect_uri: e.callbackUrl,
      response_type: "code",
      scope: (ctx?.includeInsights
        ? [...BASE_SCOPES, "read_insights"]
        : BASE_SCOPES
      ).join(","),
      state: ctx?.state ?? JSON.stringify({ state: nanoid(10) }),
    });
    return `https://www.facebook.com/dialog/oauth?${params.toString()}`;
  },

  async handleCallback(ctx: CallbackContext): Promise<Response> {
    const { code, error, errorReason, userId } = ctx;
    const e = fbEnv();

    if (error === "access_denied" && errorReason === "user_denied") {
      return callbackRedirect(
        "/socials?error=user_denied&code=FACEBOOK_001&provider=facebook"
      );
    }
    if (!code) {
      return callbackRedirect(
        "/socials?error=invalid_request&code=PARAM_001&provider=facebook"
      );
    }

    try {
      // 1. Short-lived token
      const tokenUrl = new URL(
        `https://graph.facebook.com/${GRAPH_VERSION}/oauth/access_token`
      );
      tokenUrl.searchParams.append("client_id", e.clientId);
      tokenUrl.searchParams.append("redirect_uri", e.callbackUrl);
      tokenUrl.searchParams.append("client_secret", e.clientSecret);
      tokenUrl.searchParams.append("code", code);

      const tokenRequest = await fetchTimeout(tokenUrl.toString(), {
        method: "GET",
      });
      if (!tokenRequest.ok) {
        return callbackRedirect(
          "/socials?error=token_invalid&code=FACEBOOK_002&provider=facebook"
        );
      }
      const tokenData = (await tokenRequest.json()) as FacebookTokenResponse;

      // 2. Long-lived token
      const longLivedTokenUrl = new URL(
        `https://graph.facebook.com/${GRAPH_VERSION}/oauth/access_token`
      );
      longLivedTokenUrl.searchParams.append("grant_type", "fb_exchange_token");
      longLivedTokenUrl.searchParams.append("client_id", e.clientId);
      longLivedTokenUrl.searchParams.append("client_secret", e.clientSecret);
      longLivedTokenUrl.searchParams.append(
        "fb_exchange_token",
        tokenData.access_token
      );

      const longLivedTokenResponse = await fetchTimeout(
        longLivedTokenUrl.toString(),
        { method: "GET" }
      );
      if (!longLivedTokenResponse.ok) {
        return callbackRedirect(
          "/socials?error=token_invalid&code=FACEBOOK_003&provider=facebook"
        );
      }
      const longLivedTokenData =
        (await longLivedTokenResponse.json()) as FacebookLongLivedTokenResponse;

      // 3. List every managed page, then stash it in KV for the page picker.
      try {
        if (
          !(ctx.tokenCipher && ctx.state && longLivedTokenData.access_token)
        ) {
          throw new Error("Missing Facebook selection context");
        }
        const allPages = await discoverFacebookPages(
          longLivedTokenData.access_token
        );
        if (!allPages || allPages.length === 0) {
          return callbackRedirect(
            "/socials?error=no_pages_found&code=FACEBOOK_005&provider=facebook"
          );
        }

        const selectionId = await storeFacebookPages({
          cipher: ctx.tokenCipher,
          userId,
          temporaryStore: ctx.temporaryStore,
          state: ctx.state,
          targets: allPages,
        });
        const query = new URLSearchParams({
          selection: selectionId,
          state: ctx.state,
        });
        return callbackRedirect("/facebook-page-select?" + query);
      } catch {
        return callbackRedirect(
          "/socials?error=pages_fetch_failed&code=FACEBOOK_004&provider=facebook"
        );
      }
    } catch {
      return callbackRedirect(
        "/socials?error=server_error&code=FACEBOOK_500&provider=facebook"
      );
    }
  },
};

// ── Page picker (multi-step step 2) ─────────────────────────────────────────

export interface ConnectFacebookPageInput {
  /** The OAuth `code` used to key the KV entry (`fb-pages-<externalId>-<code>`). */
  code: string;
  pageId: string;
  pageName: string;
  /** External (Clerk) user id used to build the KV key. */
  externalId: string;
  upsert: CallbackContext["upsert"];
  temporaryStore: CallbackContext["temporaryStore"];
}

export type ConnectFacebookPageResult =
  | { readonly status: "connected" }
  | {
      readonly status: "transfer_required";
      readonly connectionId: string;
      readonly sourceWorkspaceId: string;
    };

/** Compatibility for pre-rollout fb-pages entries. Remove after their ten-minute TTL. */
export async function connectFacebookPage(
  input: ConnectFacebookPageInput
): Promise<ConnectFacebookPageResult> {
  const key = `fb-pages-${input.externalId}-${input.code}`;
  const facebookPagesKV = input.temporaryStore;

  const encryptedData = await facebookPagesKV.get(key);
  if (!encryptedData) {
    throw new Error("Facebook pages data not found or expired");
  }

  const cipher = makeTokenCipher(process.env.ENCRYPTION_SECRET ?? "");
  const decryptedData = await Effect.runPromise(
    cipher.decrypt({ ciphertext: encryptedData, cipherVersion: "v1" })
  );
  const rawPages = JSON.parse(decryptedData);

  const parsed = FacebookPagesWithTokenSchema.safeParse(rawPages);
  if (!parsed.success) {
    throw new Error("Invalid Facebook pages data structure");
  }
  const pages: FacebookPagesWithToken = parsed.data;

  const selectedPage = pages.find((page) => page.id === input.pageId);
  if (!selectedPage?.access_token) {
    throw new Error("Selected Facebook page not found");
  }
  const pageAccessToken = selectedPage.access_token;

  const result = await input.upsert({
    socialType: "FACEBOOK",
    accessToken: pageAccessToken,
    profileId: input.pageId,
    username: selectedPage.name,
    fullName: selectedPage.name,
  });
  await facebookPagesKV.delete(key);
  return result.status === "transfer_required"
    ? result
    : { status: "connected" };
}
