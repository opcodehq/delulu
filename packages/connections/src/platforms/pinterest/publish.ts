import { pinterestSettingsSchema } from "@delulu/core/publishing/pinterest";
import type { SocialPublishInputType } from "@delulu/core/publishing/post";
import axios from "axios";
import { Effect, Schema } from "effect";
import {
  ambiguousPublish,
  type ConnectionError,
  fromUnknownCreate,
  fromUnknownHttp,
  invalidMedia,
  profileNotFound,
  publishRejected,
} from "../../errors";
import { ConnectionStore } from "../../services/connection-store";
import type { PlatformPublisher, PostResult } from "../../types";
import { API_BASE, PROVIDER, TITLE_LIMIT } from "./constants";

const PinResponse = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(/^\d+$/)),
});

const publishContent = (
  content: SocialPublishInputType,
  accessToken: string,
  profileId: string
): Effect.Effect<PostResult, ConnectionError> =>
  Effect.gen(function* () {
    const segment = content.content[0];
    if (
      !segment ||
      content.content.length !== 1 ||
      segment.media.length !== 1 ||
      segment.media[0]?.mediaType !== "IMAGE" ||
      !segment.media[0].url
    ) {
      return yield* invalidMedia(PROVIDER, "Publish exactly one image per Pin");
    }
    const image = segment.media[0];
    const setting = content.providerSettings;
    const parsed = pinterestSettingsSchema.safeParse(
      setting?.type === "PINTEREST" && setting.socialProviderId === profileId
        ? setting.settings
        : {}
    );
    if (!(parsed.success && parsed.data.boardId)) {
      return yield* publishRejected(
        PROVIDER,
        "Select a valid board and destination link before publishing"
      );
    }
    if (segment.title && segment.title.length > TITLE_LIMIT) {
      return yield* publishRejected(
        PROVIDER,
        `Pin titles must be at most ${TITLE_LIMIT} characters`
      );
    }
    const settings = parsed.data;
    // A missing or revoked board must fail rather than choose another destination.
    yield* Effect.tryPromise({
      try: () =>
        axios.get(`${API_BASE}/boards/${settings.boardId}`, {
          headers: { Authorization: `Bearer ${accessToken}` },
          maxRedirects: 0,
          timeout: 30_000,
        }),
      catch: (error) => fromUnknownHttp(PROVIDER, error),
    });
    const response = yield* Effect.tryPromise({
      try: () =>
        axios
          .post(
            `${API_BASE}/pins`,
            {
              board_id: settings.boardId,
              ...(settings.boardSectionId
                ? { board_section_id: settings.boardSectionId }
                : {}),
              ...(settings.destinationLink
                ? { link: settings.destinationLink }
                : {}),
              title:
                segment.title || segment.text.slice(0, TITLE_LIMIT) || "Pin",
              description: segment.text,
              ...(image.altText ? { alt_text: image.altText } : {}),
              media_source: { source_type: "image_url", url: image.url },
            },
            {
              headers: {
                Authorization: `Bearer ${accessToken}`,
                "Content-Type": "application/json",
              },
              maxRedirects: 0,
              timeout: 30_000,
            }
          )
          .then((result) => result.data as unknown),
      catch: (error) => fromUnknownCreate(PROVIDER, error),
    });
    const pin = yield* Schema.decodeUnknownEffect(PinResponse)(response).pipe(
      Effect.mapError(() => ambiguousPublish(PROVIDER))
    );
    return {
      platformPostId: pin.id,
      postId: content.postId,
      platformId: profileId,
      platformPostUrl: `https://www.pinterest.com/pin/${pin.id}/`,
      postedAt: new Date(),
    };
  });

export const pinterestPublisher: PlatformPublisher = {
  id: "PINTEREST",
  publish: (ctx) =>
    Effect.gen(function* () {
      const store = yield* ConnectionStore;
      const profile = yield* store.getSocialProviderWithDecryptedTokens(
        ctx.socialProviderId
      );
      if (!profile?.accessToken) {
        return yield* profileNotFound(PROVIDER);
      }
      return yield* publishContent(
        ctx.content,
        profile.accessToken,
        profile._id
      );
    }),
};
