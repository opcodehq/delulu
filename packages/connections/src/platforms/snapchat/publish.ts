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
import { snapchatRules } from "./rules";
import { uploadSpotlight } from "./upload";

const provider = "Snapchat";
const receipt = z.object({
  request_status: z.literal("SUCCESS"),
  spotlight_id: z.string().regex(/^[A-Za-z0-9_-]+$/),
});
const publish = Effect.fn("Snapchat.publish")(function* ({
  content,
  socialProviderId,
  providerState,
  persistProviderState,
}: PublishContext) {
  if (providerState?.snapchatAttempt !== undefined) {
    return yield* ambiguousPublish(provider);
  }
  const [segment] = content.content;
  const url = segment?.media[0]?.url;
  if (!segment || content.content.length !== 1 || !url) {
    return yield* invalidMedia(provider, "One Spotlight video is required");
  }
  const checked = snapchatRules.validate(segment);
  if (!checked.valid) {
    return yield* invalidMedia(provider, checked.errors.join(". "));
  }
  const settings = content.providerSettings;
  const locale =
    settings?.type === "SNAPCHAT" ? settings.settings.locale : "en_US";
  const store = yield* ConnectionStore;
  const account =
    yield* store.getSocialProviderWithDecryptedTokens(socialProviderId);
  if (account?.socialType !== "SNAPCHAT" || !account.profileId) {
    return yield* profileNotFound(provider);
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
  const mediaId = yield* Effect.tryPromise({
    try: () => uploadSpotlight(profile.id, token, url),
    catch: () =>
      publishRejected(
        provider,
        "Media upload did not complete. Verify Public Profile permissions and source availability."
      ),
  });
  if (!mediaId) {
    return yield* invalidMedia(provider, "Use an MP4 video up to 280 MiB");
  }
  if (persistProviderState) {
    yield* Effect.tryPromise({
      try: () =>
        persistProviderState({
          snapchatAttempt: { profileId: profile.id, mediaId },
        }),
      catch: () => publishRejected(provider, "Could not save media receipt"),
    });
  }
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
  return {
    platformPostId: result.spotlight_id,
    postId: content.postId,
    platformId: account._id,
    platformPostUrl:
      "https://www.snapchat.com/spotlight/" + result.spotlight_id,
    postedAt: new Date(),
  };
});
export const snapchatPublisher: PlatformPublisher = { id: "SNAPCHAT", publish };
