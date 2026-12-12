import {
  callbackRedirect,
  transferRequiredRedirect,
} from "../../callback-response";
import type { PlatformAuth } from "../../types";
import { BLUESKY_HOST, scopes } from "./constants";
import { type Credentials, encodeSession, makeClient, pending } from "./oauth";

export const blueskyAuth: PlatformAuth = {
  scopes,
  isMultiStep: false,
  async getConnectUrl(ctx) {
    if (!ctx?.state) {
      throw new Error("Missing connection state");
    }
    const url = await makeClient({}, pending(ctx)).authorize(BLUESKY_HOST, {
      state: ctx.state,
    });
    if (url.origin !== BLUESKY_HOST || !url.searchParams.has("request_uri")) {
      throw new Error("Invalid authorization URL");
    }
    return url.href;
  },
  async handleCallback(ctx) {
    const origin = process.env.BLUESKY_API_ORIGIN;
    const fail = (error: string) =>
      callbackRedirect("/socials?error=" + error + "&provider=bluesky");
    if (!(ctx.state && origin)) {
      return fail("invalid_request");
    }
    const store = pending(ctx);
    if (ctx.error || !ctx.code || ctx.issuer !== BLUESKY_HOST) {
      await store.del(ctx.state);
      return fail(
        ctx.error === "access_denied" ? "user_denied" : "invalid_request"
      );
    }
    const credentials: Credentials = {};
    const client = makeClient(credentials, store, origin);
    const { session } = await client.callback(
      new URLSearchParams({ state: ctx.state, code: ctx.code, iss: ctx.issuer })
    );
    const response = await session.fetchHandler(
      `/xrpc/com.atproto.repo.describeRepo?repo=${encodeURIComponent(session.did)}`
    );
    if (!response.ok) {
      return fail("user_fetch_failed");
    }
    const profile = (await response.json()) as { did: string; handle: string };
    if (
      profile.did !== session.did ||
      typeof profile.handle !== "string" ||
      !profile.handle ||
      !credentials.value
    ) {
      return fail("user_fetch_failed");
    }
    const result = await ctx.upsert({
      socialType: "BLUESKY",
      accessToken: encodeSession(credentials.value, origin),
      profileId: session.did,
      username: profile.handle,
      fullName: profile.handle,
    });
    if (result.status === "transfer_required") {
      return transferRequiredRedirect({ platform: "bluesky", ...result });
    }
    ctx.onConnected?.({ provider: "bluesky", username: profile.handle });
    return callbackRedirect("/socials?success=true&provider=bluesky");
  },
};
