import { Effect } from "effect";
import { z } from "zod";
import {
  ambiguousPublish,
  invalidMedia,
  networkError,
  profileNotFound,
  publishRejected,
  tokenExpired,
} from "../../errors";
import { recordPublication } from "../../post-receipt";
import { requirePublishAccess } from "../../publish-progress";
import { ConnectionStore } from "../../services/connection-store";
import type { PlatformPublisher, PublishContext } from "../../types";
import { signerCredentials, verifyFarcasterSigner } from "./auth";
import { castHash } from "./cast";
import { API_BASE, PROVIDER } from "./constants";
import { farcasterRules } from "./rules";

const receipt = z.object({
  success: z.literal(true),
  cast: z.object({
    hash: castHash,
    author: z.object({ fid: z.number().int().positive().safe() }),
  }),
});

async function castKey(postId: string, target: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify([postId, target]))
  );
  return Array.from(new Uint8Array(digest, 0, 8), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
}

const publish = Effect.fn("Farcaster.publish")(function* (ctx: PublishContext) {
  const { content, socialProviderId } = ctx;
  if (Object.keys(ctx.providerState ?? {}).length) {
    return yield* ambiguousPublish(PROVIDER);
  }
  const settings = content.providerSettings;
  if (
    content.socialProviderId !== socialProviderId ||
    (settings &&
      (settings.type !== "FARCASTER" ||
        settings.socialProviderId !== socialProviderId))
  ) {
    return yield* publishRejected(
      PROVIDER,
      "Select the matching Farcaster account"
    );
  }
  const [cast] = content.content;
  if (!cast || content.content.length !== 1) {
    return yield* invalidMedia(PROVIDER, "Provide one cast");
  }
  const validation = farcasterRules.validate(cast);
  if (!validation.valid) {
    return yield* invalidMedia(PROVIDER, validation.errors.join(". "));
  }
  const store = yield* ConnectionStore;
  const profile =
    yield* store.getSocialProviderWithDecryptedTokens(socialProviderId);
  if (
    !profile?.profileId ||
    profile.socialType !== "FARCASTER" ||
    profile._id !== socialProviderId
  ) {
    return yield* profileNotFound(PROVIDER);
  }
  const credentials = yield* Effect.try({
    try: () => signerCredentials.parse(JSON.parse(profile.accessToken)),
    catch: () =>
      tokenExpired(PROVIDER, "Reconnect with an approved Farcaster signer"),
  });
  const fid = yield* Effect.tryPromise({
    try: () => verifyFarcasterSigner(credentials),
    catch: () => networkError(PROVIDER, "signer verification"),
  });
  if (fid !== profile.profileId) {
    return yield* tokenExpired(
      PROVIDER,
      "Reconnect the approved signer for this Farcaster account"
    );
  }
  const channel =
    settings?.type === "FARCASTER"
      ? settings.settings.channelId?.trim()
      : undefined;
  const idem = yield* Effect.promise(() =>
    castKey(content.postId, socialProviderId)
  );
  yield* requirePublishAccess(ctx, PROVIDER, fid);
  const response = yield* Effect.tryPromise({
    try: () =>
      fetch(API_BASE + "/cast/", {
        method: "POST",
        redirect: "manual",
        signal: AbortSignal.timeout(15_000),
        headers: {
          "x-api-key": credentials.apiKey,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          signer_uuid: credentials.signerUuid,
          text: cast.text,
          idem,
          ...(channel && { channel_id: channel }),
          ...(cast.media.length && {
            embeds: cast.media.map(({ url }) => ({ url })),
          }),
        }),
      }),
    catch: () => ambiguousPublish(PROVIDER),
  });
  if ([401, 403].includes(response.status)) {
    return yield* tokenExpired(PROVIDER);
  }
  if ([400, 422].includes(response.status)) {
    return yield* publishRejected(
      PROVIDER,
      "Check cast content and channel access"
    );
  }
  if (!response.ok) {
    return yield* ambiguousPublish(PROVIDER);
  }
  const result = yield* Effect.tryPromise({
    try: async () => receipt.parse(await response.json()),
    catch: () => ambiguousPublish(PROVIDER),
  });
  if (String(result.cast.author.fid) !== fid) {
    return yield* ambiguousPublish(PROVIDER);
  }
  return {
    ...(yield* recordPublication(ctx, {
      platform: "FARCASTER",
      postId: content.postId,
      connectionId: socialProviderId,
      profileId: fid,
      channelId: channel || null,
      remoteId: result.cast.hash,
    })),
    postId: content.postId,
    platformId: profile._id,
    postedAt: new Date(),
  };
});
export const farcasterPublisher: PlatformPublisher = {
  id: "FARCASTER",
  publish,
};
