import type { MediaType } from "@delulu/core/publishing/post";
import axios from "axios";
import { Effect } from "effect";
import {
  ambiguousPublish,
  fromUnknownCreate,
  fromUnknownHttp,
  invalidMedia,
  mediaProcessingError,
  PublishContinuation,
} from "../../errors";
import type { PublishContext } from "../../types";
import { storyCheckpoint } from "./checkpoint";
import { POLL_INTERVAL_MS, POLL_MAX_ATTEMPTS, PROVIDER } from "./constants";
import {
  type FacebookProfile,
  graph,
  graphOptions,
  initializeVideoUpload,
  uploadPhoto,
  uploadVideoContent,
} from "./upload";

const digits = /^[1-9][0-9]*$/;
const postId = /^(?:[1-9][0-9]*_)?[1-9][0-9]*$/;
function id(value: unknown, pattern = digits) {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) {
    return String(value);
  }
  return typeof value === "string" && pattern.test(value) ? value : undefined;
}

interface Story {
  media_id?: unknown;
  media_type?: unknown;
  post_id?: unknown;
  status?: unknown;
  url?: unknown;
}

const storyPath = /^\/stories\/[1-9][0-9]*\/?$/;

// Only use a provider permalink when it points at a Facebook Story.
function permalink(value: unknown) {
  const url = typeof value === "string" ? URL.parse(value) : null;
  return url &&
    ["https://www.facebook.com", "https://facebook.com"].includes(url.origin) &&
    !url.username &&
    !url.password &&
    storyPath.test(url.pathname)
    ? url.origin + url.pathname
    : "";
}

const lookup = Effect.fnUntraced(function* (
  profile: FacebookProfile,
  mediaId: string,
  kind: string,
  timeout?: number
) {
  const rows = yield* Effect.tryPromise({
    try: async () => {
      const response = await axios.get<{ data?: Story[] }>(
        graph(profile.profileId + "/stories"),
        {
          ...graphOptions(profile),
          ...(timeout ? { timeout } : {}),
          params: {
            fields: "post_id,media_id,media_type,status,url",
            limit: 100,
          },
        }
      );
      return response.data?.data;
    },
    catch: (error) => fromUnknownHttp(PROVIDER, error),
  });
  if (!Array.isArray(rows)) {
    return;
  }
  const matches = rows.filter(
    (row) =>
      id(row?.media_id) === mediaId &&
      row.media_type === kind &&
      (row.status === "PUBLISHED" || row.status === "ARCHIVED")
  );
  if (matches.length !== 1) {
    return;
  }
  const platformPostId = id(matches[0].post_id, postId);
  if (platformPostId) {
    return { platformPostId, platformPostUrl: permalink(matches[0].url) };
  }
});

export const publishStory = Effect.fnUntraced(function* (
  profile: FacebookProfile,
  media: MediaType,
  ctx: PublishContext
) {
  const kind = media.mediaType === "VIDEO" ? "video" : "photo";
  const state = ctx.providerState ?? {};
  const saved = storyCheckpoint(state);
  if (
    Object.keys(state).length &&
    (!saved || saved.pageId !== profile.profileId || saved.kind !== kind)
  ) {
    return yield* ambiguousPublish(PROVIDER);
  }
  const persist = ctx.persistProviderState;
  const save = (mediaId: string, polls: number) =>
    persist
      ? Effect.tryPromise({
          try: () =>
            persist({
              facebookPageId: profile.profileId,
              facebookStoryMediaId: mediaId,
              facebookStoryType: kind,
              facebookPolls: polls,
            }),
          catch: () => ambiguousPublish(PROVIDER),
        })
      : Effect.void;
  const defer = Effect.fnUntraced(function* (mediaId: string, polls: number) {
    if (!persist || polls >= POLL_MAX_ATTEMPTS) {
      return yield* ambiguousPublish(PROVIDER);
    }
    yield* save(mediaId, polls);
    return yield* new PublishContinuation({
      code: "PUBLISH_CONTINUATION",
      provider: PROVIDER,
      retryable: true,
      message: "Check Facebook Story publication",
      resumeAt: Date.now() + POLL_INTERVAL_MS,
    });
  });
  if (saved) {
    const receipt = yield* lookup(profile, saved.mediaId, kind).pipe(
      Effect.catch((error) =>
        error.retryable
          ? Effect.succeed(undefined)
          : Effect.fail(ambiguousPublish(PROVIDER))
      )
    );
    if (receipt) {
      return receipt;
    }
    return yield* defer(saved.mediaId, saved.polls + 1);
  }
  if (!media.url) {
    return yield* invalidMedia(PROVIDER, "Story media is missing");
  }
  let mediaId: string | undefined;
  if (kind === "photo") {
    mediaId = id(yield* uploadPhoto(media, profile));
  } else {
    const upload = yield* initializeVideoUpload(profile, "video_stories");
    mediaId = id(upload.videoId);
    if (mediaId) {
      yield* uploadVideoContent(
        upload.uploadUrl,
        media.url,
        profile.accessToken
      );
    }
  }
  if (!mediaId) {
    return yield* mediaProcessingError(PROVIDER, "Missing Story media ID");
  }
  // Persist before the only externally visible write. Resumption is read-only.
  yield* save(mediaId, 0);
  const body =
    kind === "photo"
      ? { photo_id: mediaId }
      : { video_id: mediaId, upload_phase: "finish" };
  const result = yield* Effect.tryPromise({
    try: async () =>
      (
        await axios.post<{ success?: boolean; post_id?: unknown }>(
          graph(profile.profileId + "/" + kind + "_stories"),
          body,
          graphOptions(profile)
        )
      ).data,
    catch: (error) => fromUnknownCreate(PROVIDER, error),
  }).pipe(
    Effect.catch((error) =>
      error.code === "AMBIGUOUS_PUBLISH" || error.retryable
        ? Effect.succeed(undefined)
        : Effect.fail(error)
    )
  );
  const platformPostId =
    result?.success === true ? id(result.post_id, postId) : undefined;
  if (!platformPostId) {
    return yield* defer(mediaId, 1);
  }
  // Bound optional link discovery. A listing failure cannot undo a confirmed publish.
  const listed = yield* lookup(profile, mediaId, kind, 2000).pipe(
    Effect.catch(() => Effect.succeed(undefined))
  );
  return {
    platformPostId,
    platformPostUrl:
      listed?.platformPostId === platformPostId ? listed.platformPostUrl : "",
  };
});
