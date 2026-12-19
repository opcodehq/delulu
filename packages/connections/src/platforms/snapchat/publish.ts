import { providerSettingSchema } from "@delulu/core/publishing/post";
import { Effect } from "effect";
import { z } from "zod";
import {
  ambiguousPublish,
  invalidMedia,
  isConnectionError,
  profileNotFound,
  publishRejected,
  tokenExpired,
} from "../../errors";
import { checkPublishAccess } from "../../publish-progress";
import { ConnectionStore } from "../../services/connection-store";
import { ensureFreshCredentials } from "../../services/token-service";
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
const publish = Effect.fn("Snapchat.publish")(function* (ctx: PublishContext) {
  const { content, socialProviderId, providerState, persistProviderState } =
    ctx;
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
  const fingerprintFor = async (source: string | null) => {
    const identity = JSON.stringify([
      socialProviderId,
      content.postId,
      video.bucketKey,
      source,
      segment.text,
      locale,
    ]);
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(identity)
    );
    return Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, "0")
    ).join("");
  };
  // Both download URLs rotate when the worker re-signs a workspace video.
  const source = video.bucketUrl ?? url;
  const fingerprint = yield* Effect.promise(() =>
    fingerprintFor(video.bucketKey ? null : source)
  );
  if (ready && ready.fingerprint !== fingerprint) {
    // An older ready checkpoint can still match an unchanged URL. Remove
    // this fallback one hour after the last pre-upgrade worker stops.
    if (
      !video.bucketKey ||
      ready.fingerprint !==
        (yield* Effect.promise(() => fingerprintFor(source)))
    ) {
      return yield* ambiguousPublish(provider);
    }
  }
  const store = yield* ConnectionStore;
  const readGrant = Effect.gen(function* () {
    const selected =
      yield* store.getSocialProviderWithDecryptedTokens(socialProviderId);
    if (selected?.socialType !== "SNAPCHAT" || !selected.profileId) {
      return yield* profileNotFound(provider);
    }
    if (ready && ready.profileId !== selected.profileId) {
      return yield* ambiguousPublish(provider);
    }
    const { accessToken } = yield* ensureFreshCredentials(
      socialProviderId,
      selected
    );
    return { profileId: selected.profileId, token: accessToken };
  });
  const { profileId, token } = yield* readGrant;
  const verifyProfile = (token: string) =>
    Effect.gen(function* () {
      const profile = yield* Effect.tryPromise({
        try: () => myProfile(token),
        catch: () =>
          publishRejected(provider, "Unable to verify the Public Profile"),
      });
      if (profile?.id !== profileId) {
        return yield* tokenExpired(
          provider,
          "Reconnect the selected Snapchat Public Profile"
        );
      }
    });
  yield* verifyProfile(token);
  const owner = {
    profileId,
    connectionId: socialProviderId,
    postId: content.postId,
    locale,
  };
  const mediaId =
    ready?.mediaId ??
    (yield* Effect.tryPromise({
      try: () =>
        uploadSpotlight(profileId, token, url, () =>
          checkPublishAccess(ctx, provider, profileId)
        ),
      catch: (error) =>
        isConnectionError(error)
          ? error
          : publishRejected(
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
            profileId,
            mediaId,
            fingerprint,
            finalizedAt: Date.now(),
          },
        }),
      catch: () => publishRejected(provider, "Could not save finalized media"),
    });
  }
  // A multipart upload may outlive the grant or its access token.
  const current = yield* readGrant;
  if (current.profileId !== profileId) {
    return yield* profileNotFound(provider);
  }
  if (current.token !== token) {
    yield* verifyProfile(current.token);
  }
  yield* Effect.tryPromise({
    try: () =>
      persistProviderState(
        {
          snapchatAttempt: { ...owner, mediaId },
        },
        { beforePublishTo: profileId }
      ),
    catch: () =>
      publishRejected(
        provider,
        "Could not confirm the active target for Spotlight submission"
      ),
  });
  const response = yield* Effect.tryPromise({
    try: () =>
      fetch(api + "/v1/public_profiles/" + profileId + "/spotlights", {
        method: "POST",
        redirect: "manual",
        signal: AbortSignal.timeout(30_000),
        headers: {
          Authorization: "Bearer " + current.token,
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
      ...owner,
      spotlightId: result.spotlight_id,
    })
  ).pipe(Effect.result);
  return {
    ...spotlightPublication(result.spotlight_id),
    postId: content.postId,
    platformId: socialProviderId,
    postedAt: new Date(),
  };
});
export const snapchatPublisher: PlatformPublisher = { id: "SNAPCHAT", publish };
