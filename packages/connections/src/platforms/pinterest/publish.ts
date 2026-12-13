import { pinterestSettingsSchema } from "@delulu/core/publishing/pinterest";
import axios from "axios";
import { Effect, Schema } from "effect";
import {
  ambiguousPublish,
  type ConnectionError,
  fromUnknownCreate,
  fromUnknownHttp,
  invalidMedia,
  publishRejected,
} from "../../errors";
import { ensureFreshToken } from "../../services/token-service";
import type {
  PlatformPublisher,
  PostResult,
  PublishContext,
} from "../../types";
import { pinIdPattern, pinPublication } from "./checkpoint";
import { API_BASE, PROVIDER, TITLE_LIMIT } from "./constants";
import { pinterestRules } from "./rules";
import { preparePinterestVideo } from "./video";

const PinResponse = Schema.Struct({
  board_id: Schema.optional(Schema.NullOr(Schema.String)),
  board_section_id: Schema.optional(Schema.NullOr(Schema.String)),
  id: Schema.String.check(Schema.isPattern(pinIdPattern)),
});

const publishContent = (
  ctx: PublishContext,
  accessToken: string,
  profileId: string
): Effect.Effect<PostResult, ConnectionError> =>
  Effect.gen(function* () {
    const { content } = ctx;
    const segment = content.content[0];
    const media = segment?.media[0];
    if (
      !segment ||
      content.content.length !== 1 ||
      segment.media.length !== 1 ||
      !pinterestRules.validate(segment).valid ||
      !media?.url
    ) {
      return yield* invalidMedia(
        PROVIDER,
        "Provide one image or video with a valid Pin description"
      );
    }
    if (
      media.mediaType !== "VIDEO" &&
      Object.keys(ctx.providerState ?? {}).length
    ) {
      return yield* ambiguousPublish(PROVIDER);
    }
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
    const board = yield* Effect.tryPromise({
      try: () =>
        axios.get(`${API_BASE}/boards/${settings.boardId}`, {
          headers: { Authorization: `Bearer ${accessToken}` },
          maxRedirects: 0,
          timeout: 30_000,
        }),
      catch: (error) => fromUnknownHttp(PROVIDER, error),
    });
    if (board.data?.is_ads_only) {
      return yield* publishRejected(
        PROVIDER,
        "Choose a board that accepts organic Pins."
      );
    }
    if (board.data?.id !== settings.boardId) {
      return yield* publishRejected(
        PROVIDER,
        "Pinterest returned a different board. Check the selected destination."
      );
    }
    const mediaSource =
      media.mediaType === "VIDEO"
        ? {
            source_type: "video_id",
            media_id: yield* preparePinterestVideo(
              ctx,
              parsed.data.boardId,
              media.url,
              accessToken
            ),
            ...(media.thumbnailBucketUrl
              ? { cover_image_url: media.thumbnailBucketUrl }
              : {
                  cover_image_key_frame_time: Math.floor(
                    media.thumbnailTimestamp ?? 0
                  ),
                }),
          }
        : { source_type: "image_url", url: media.url };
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
              ...(media.altText ? { alt_text: media.altText } : {}),
              media_source: mediaSource,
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
    if (
      (pin.board_id !== undefined && pin.board_id !== settings.boardId) ||
      (pin.board_section_id !== undefined &&
        (pin.board_section_id ?? "") !== (settings.boardSectionId ?? ""))
    ) {
      return yield* ambiguousPublish(PROVIDER);
    }
    const save = ctx.persistProviderState;
    if (save) {
      // If this write fails, still return the confirmed ID so the worker
      // can persist its fenced execution outcome without a second create.
      yield* Effect.tryPromise(() =>
        save({
          stage: "pinterest_published",
          pinId: pin.id,
          postId: content.postId,
          connectionId: ctx.socialProviderId,
          boardId: settings.boardId,
          boardSectionId: settings.boardSectionId || null,
        })
      ).pipe(Effect.result);
    }
    return {
      ...pinPublication(pin.id),
      postId: content.postId,
      platformId: profileId,
      postedAt: new Date(),
    };
  });

export const pinterestPublisher: PlatformPublisher = {
  id: "PINTEREST",
  publish: (ctx) =>
    Effect.gen(function* () {
      const accessToken = yield* ensureFreshToken(ctx.socialProviderId);
      return yield* publishContent(ctx, accessToken, ctx.socialProviderId);
    }),
};
