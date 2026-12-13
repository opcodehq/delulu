import { providerSettingSchema } from "@delulu/core/publishing/post";
import { Effect } from "effect";
import { z } from "zod";
import {
  ambiguousPublish,
  invalidMedia,
  profileNotFound,
  publishRejected,
  tokenExpired,
} from "../../errors";
import { ConnectionStore } from "../../services/connection-store";
import { ensureFreshToken } from "../../services/token-service";
import type { PlatformPublisher, PublishContext } from "../../types";
import { api, myProfile } from "./auth";
import {
  spotlightCheckpoint,
  spotlightId,
  spotlightPublication,
} from "./checkpoint";
import { snapchatRules } from "./rules";
import { uploadSpotlight } from "./upload";

const provider = "Snapchat";
const emptyState = z.object({}).strict().optional();
const receipt = z.object({
  request_status: z.literal("SUCCESS"),
  spotlight_id: spotlightId,
});
const publish = Effect.fn("Snapchat.publish")(function* ({
  content,
  socialProviderId,
  providerState,
  persistProviderState,
}: PublishContext) {
  const ready = providerState && spotlightCheckpoint(providerState);
  if (!(ready || emptyState.safeParse(providerState).success)) {
    return yield* ambiguousPublish(provider);
  }
  const [segment] = content.content;
  const video = segment?.media[0];
  const url = video?.url;
  if (!segment || content.content.length !== 1 || !url) {
    return yield* invalidMedia(provider, "One Spotlight video is required");
  }
  const checked = snapchatRules.validate(segment);
  if (!checked.valid) {
    return yield* invalidMedia(provider, checked.errors.join(". "));
  }
  if (!persistProviderState || content.socialProviderId !== socialProviderId) {
    return yield* publishRejected(
      provider,
      "A matching durable Spotlight target is required"
    );
  }
  let locale = "en_US";
  if (content.providerSettings !== undefined) {
    const parsed = providerSettingSchema.safeParse(content.providerSettings);
    if (
      !parsed.success ||
      parsed.data.type !== "SNAPCHAT" ||
      parsed.data.socialProviderId !== socialProviderId
    ) {
      return yield* publishRejected(
        provider,
        "Invalid Spotlight account or locale"
      );
    }
    locale = parsed.data.settings.locale;
  }
  // Presigned download URLs rotate between worker attempts.
  const identity = JSON.stringify([
    socialProviderId,
    content.postId,
    video.bucketKey,
    video.bucketUrl ?? url,
    segment.text,
    locale,
  ]);
  const digest = yield* Effect.promise(() =>
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(identity))
  );
  const fingerprint = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
  if (ready && ready.fingerprint !== fingerprint) {
    return yield* ambiguousPublish(provider);
  }
  const store = yield* ConnectionStore;
  const account =
    yield* store.getSocialProviderWithDecryptedTokens(socialProviderId);
  if (account?.socialType !== "SNAPCHAT" || !account.profileId) {
    return yield* profileNotFound(provider);
  }
  if (ready && ready.profileId !== account.profileId) {
    return yield* ambiguousPublish(provider);
  }
  const token = yield* ensureFreshToken(socialProviderId);
  const profile = yield* Effect.tryPromise({
    try: () => myProfile(token),
    catch: () =>
      publishRejected(provider, "Unable to verify the Public Profile"),
  });
  if (profile?.id !== account.profileId) {
    return yield* tokenExpired(
      provider,
      "Reconnect the selected Snapchat Public Profile"
    );
  }
  const mediaId =
    ready?.mediaId ??
    (yield* Effect.tryPromise({
      try: () => uploadSpotlight(profile.id, token, url),
      catch: () =>
        publishRejected(
          provider,
          "Media upload did not complete. Verify Public Profile permissions and source availability."
        ),
    }));
  if (!mediaId) {
    return yield* invalidMedia(provider, "Use an MP4 video up to 280 MiB");
  }
  if (!ready) {
    yield* Effect.tryPromise({
      try: () =>
        persistProviderState({
          snapchatReady: {
            profileId: profile.id,
            mediaId,
            fingerprint,
            finalizedAt: Date.now(),
          },
        }),
      catch: () => publishRejected(provider, "Could not save finalized media"),
    });
  }
  yield* Effect.tryPromise({
    try: () =>
      persistProviderState({
        snapchatAttempt: { profileId: profile.id, mediaId },
      }),
    catch: () => publishRejected(provider, "Could not save media receipt"),
  });
  const response = yield* Effect.tryPromise({
    try: () =>
      fetch(api + "/v1/public_profiles/" + profile.id + "/spotlights", {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(30_000),
        headers: {
          Authorization: "Bearer " + token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          media_id: mediaId,
          locale,
          description: segment.text,
        }),
      }),
    catch: () => ambiguousPublish(provider),
  });
  if (!response.ok) {
    return yield* ambiguousPublish(provider);
  }
  const result = yield* Effect.tryPromise({
    try: async () => receipt.parse(await response.json()),
    catch: () => ambiguousPublish(provider),
  });
  // The worker can still persist the confirmed result if checkpointing fails.
  yield* Effect.tryPromise(() =>
    persistProviderState({
      stage: "spotlight_published",
      profileId: profile.id,
      connectionId: socialProviderId,
      postId: content.postId,
      locale,
      spotlightId: result.spotlight_id,
    })
  ).pipe(Effect.result);
  return {
    ...spotlightPublication(result.spotlight_id),
    postId: content.postId,
    platformId: account._id,
    postedAt: new Date(),
  };
});
export const snapchatPublisher: PlatformPublisher = { id: "SNAPCHAT", publish };
