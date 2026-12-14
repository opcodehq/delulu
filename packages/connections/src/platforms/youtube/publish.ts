import {
  getValidMediaUrls,
  providerSettingSchema,
} from "@delulu/core/publishing/post";
import { youtubeContentIssue } from "@delulu/core/publishing/youtube";
import { Effect } from "effect";
import {
  ambiguousPublish,
  apiError,
  fromUnknownHttp,
  invalidMedia,
  isDefinitePublishFailure,
  PublishContinuation,
  profileNotFound,
} from "../../errors";
import { checkPublishAccess } from "../../publish-progress";
import { inspectMedia, readMediaRange } from "../../remote-media";
import { ConnectionStore } from "../../services/connection-store";
import type { PlatformPublisher, PublishContext } from "../../types";
import { refreshGoogleAccessToken } from "../google-oauth";
import { youtubeCategories } from "./categories";
import { ownedChannel } from "./channel";
import {
  canResumeYouTube,
  validUploadSession,
  validVideoId,
  type YouTubeBinding,
  youtubePublication,
} from "./checkpoint";
import { MAX_FILE_SIZE, PROVIDER } from "./constants";

const timedFetch = (url: string, init: RequestInit) =>
  fetch(url, {
    redirect: "error",
    ...init,
    signal: AbortSignal.timeout(60_000),
  });

const check = async (response: Response) => {
  if (!response.ok) {
    await response.body?.cancel();
    throw apiError(PROVIDER, response.status);
  }
  return response;
};

const authorize = Effect.fnUntraced(function* (
  refreshToken: string,
  channelId: string
) {
  const { accessToken } = yield* refreshGoogleAccessToken(
    PROVIDER,
    refreshToken
  );
  const channel = yield* Effect.tryPromise({
    try: () => ownedChannel(accessToken),
    catch: (error) => fromUnknownHttp(PROVIDER, error),
  });
  if (channel?.id !== channelId) {
    return yield* profileNotFound(PROVIDER);
  }
  return accessToken;
});

const acknowledgedRange = /^bytes=0-([0-9]+)$/;
const secondsPattern = /^\d+$/;
function deferIfRequested(response: Response) {
  const value = response.headers.get("retry-after");
  if (!value) {
    return;
  }
  const now = Date.now();
  const resumeAt = secondsPattern.test(value)
    ? now + Number(value) * 1000
    : Date.parse(value);
  if (resumeAt > now && Number.isFinite(new Date(resumeAt).getTime())) {
    throw new PublishContinuation({
      code: "PUBLISH_CONTINUATION",
      provider: PROVIDER,
      retryable: true,
      message: "Resume video upload after YouTube backoff",
      resumeAt,
    });
  }
}
const nextOffset = async (response: Response, limit: number) => {
  const range = response.headers.get("range");
  await response.body?.cancel();
  deferIfRequested(response);
  if (range === null) {
    return 0;
  }
  const next = Number(acknowledgedRange.exec(range)?.[1]) + 1;
  if (!Number.isSafeInteger(next) || next > limit) {
    throw ambiguousPublish(PROVIDER);
  }
  return next;
};

/** Persist the session before sending bytes, then probe it on every restart. */
async function uploadVideo(
  ctx: PublishContext,
  video: { url: string; thumbnailBucketUrl?: string | null },
  identity: YouTubeBinding,
  accessToken: string,
  persist: NonNullable<PublishContext["persistProviderState"]>
) {
  const authorization = "Bearer " + accessToken;
  const started = Date.now();
  const content = ctx.content.content[0];
  const settings =
    ctx.content.providerSettings?.type === "YOUTUBE"
      ? ctx.content.providerSettings.settings
      : undefined;
  const state = { ...ctx.providerState };
  if (settings?.category && !state.youtubeUploadUrl) {
    const { id, regionCode } = settings.category;
    const options = await youtubeCategories(accessToken, regionCode);
    if (!options.some((option) => option.id === id)) {
      throw invalidMedia(
        PROVIDER,
        "This YouTube category is unavailable. Choose another category or use the default."
      );
    }
  }
  const videoUrl = video.url;
  // A completed upload must be recoverable even after the original media expires.
  // Sessions created before size checkpoints still need one source inspection.
  let source: Awaited<ReturnType<typeof inspectMedia>> | undefined;
  let size: number;
  if (typeof state.youtubeUploadSize === "number") {
    size = state.youtubeUploadSize;
  } else {
    source = await inspectMedia(videoUrl);
    size = source.size;
  }
  if (size > MAX_FILE_SIZE) {
    throw invalidMedia(PROVIDER, "Video exceeds YouTube file limit");
  }
  let session =
    typeof state.youtubeUploadUrl === "string"
      ? state.youtubeUploadUrl
      : undefined;
  if (!session) {
    if (!source) {
      throw ambiguousPublish(PROVIDER);
    }
    const paid = settings?.hasPaidProductPlacement;
    const parts =
      paid === undefined
        ? "snippet,status"
        : "snippet,status,paidProductPlacementDetails";
    await checkPublishAccess(ctx, PROVIDER, identity.channelId);
    const response = await check(
      await timedFetch(
        `https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=${parts}`,
        {
          method: "POST",
          headers: {
            authorization,
            "content-type": "application/json",
            "x-upload-content-length": String(size),
            "x-upload-content-type": source.mimeType,
          },
          body: JSON.stringify({
            paidProductPlacementDetails:
              paid === undefined
                ? undefined
                : { hasPaidProductPlacement: paid },
            snippet: {
              title:
                content.title?.trim() ||
                Array.from(content.text.trim()).slice(0, 80).join("") ||
                "Untitled video",
              description: content.text,
              tags: content.tags ?? [],
              categoryId: settings?.category?.id,
            },
            status: {
              privacyStatus: settings?.privacy?.toLowerCase() ?? "public",
              selfDeclaredMadeForKids: settings?.madeForKids ?? false,
              containsSyntheticMedia: settings?.containsSyntheticMedia,
            },
          }),
        }
      )
    );
    session = response.headers.get("location") ?? undefined;
    await response.body?.cancel();
    if (!validUploadSession(session)) {
      throw ambiguousPublish(PROVIDER);
    }
    if (source.etag) {
      state.youtubeUploadEtag = source.etag;
    }
    state.youtubeUploadSize = size;
    state.youtubeUploadUrl = session;
    state.youtubeBinding = identity;
    await persist(state);
  }
  // Probe the provider after every restart, including a lost final response.
  const probeHeaders = {
    authorization,
    "content-range": `bytes */${size}`,
  };
  const probe = () =>
    timedFetch(session!, {
      method: "PUT",
      redirect: "manual",
      headers: probeHeaders,
      body: new Uint8Array(),
    });
  let response = await probe();
  let offset = 0;
  if (response.status === 308) {
    offset = await nextOffset(response, size);
    while (offset < size) {
      source ??= await inspectMedia(videoUrl);
      if (state.youtubeUploadEtag && state.youtubeUploadEtag !== source.etag) {
        throw invalidMedia(PROVIDER, "Video changed during YouTube upload");
      }
      if (source.size !== size) {
        throw invalidMedia(
          PROVIDER,
          "Video size changed during YouTube upload"
        );
      }
      if (Date.now() - started > 10 * 60_000) {
        throw new PublishContinuation({
          code: "PUBLISH_CONTINUATION",
          provider: PROVIDER,
          retryable: true,
          message: "Resume video upload",
          resumeAt: Date.now() + 1000,
        });
      }
      const end = Math.min(offset + 8 * 1024 * 1024, size) - 1;
      const bytes = await readMediaRange(source, offset, end);
      await checkPublishAccess(ctx, PROVIDER, identity.channelId);
      response = await timedFetch(session, {
        method: "PUT",
        redirect: "manual",
        headers: {
          authorization,
          "content-type": source.mimeType,
          "content-range": `bytes ${offset}-${end}/${size}`,
        },
        body: bytes,
      });
      if (response.status !== 308) {
        break;
      }
      const next = await nextOffset(response, end + 1);
      if (next <= offset) {
        throw ambiguousPublish(PROVIDER);
      }
      offset = next;
    }
  }
  if (response.status === 308) {
    // All bytes were acknowledged, but the resource may still be finalizing.
    response = await probe();
    if (response.status === 308) {
      await response.body?.cancel();
      deferIfRequested(response);
      throw new PublishContinuation({
        code: "PUBLISH_CONTINUATION",
        provider: PROVIDER,
        retryable: true,
        message: "Await video upload finalization",
        resumeAt: Date.now() + 30_000,
      });
    }
  }
  if (response.status === 404 || response.status === 410) {
    const {
      youtubeUploadUrl: _expired,
      youtubeUploadSize: _size,
      youtubeUploadEtag: _etag,
      youtubeBinding: _binding,
      ...remainingState
    } = state;
    await persist(remainingState);
  }
  await check(response);
  const receipt = (await response.json()) as {
    id?: unknown;
    snippet?: { channelId?: unknown };
  };
  if (
    !validVideoId(receipt?.id) ||
    receipt.snippet?.channelId !== identity.channelId
  ) {
    throw ambiguousPublish(PROVIDER);
  }
  const confirmed = {
    youtubeVideoId: receipt.id,
    youtubeThumbnailComplete: !video.thumbnailBucketUrl,
    youtubeBinding: identity,
  };
  await persist(confirmed);
  return confirmed;
}

async function uploadThumbnail(
  ctx: PublishContext,
  channelId: string,
  id: string,
  thumbnailUrl: string,
  accessToken: string
) {
  const thumbnail = await inspectMedia(thumbnailUrl);
  const bytes = await readMediaRange(
    thumbnail,
    0,
    thumbnail.size - 1,
    2 * 1024 * 1024
  );
  await checkPublishAccess(ctx, PROVIDER, channelId);
  const response = await check(
    await timedFetch(
      `https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${encodeURIComponent(id)}`,
      {
        method: "POST",
        headers: {
          authorization: "Bearer " + accessToken,
          "content-type": thumbnail.mimeType,
        },
        body: bytes,
      }
    )
  );
  await response.body?.cancel();
}

export const youtubePublisher: PlatformPublisher = {
  id: "YOUTUBE",
  publish: (ctx) =>
    Effect.gen(function* () {
      const store = yield* ConnectionStore;
      const profile = yield* store.getSocialProviderWithDecryptedTokens(
        ctx.socialProviderId
      );
      if (
        !profile?.profileId ||
        profile._id !== ctx.socialProviderId ||
        profile.socialType !== "YOUTUBE" ||
        ctx.content.socialProviderId !== ctx.socialProviderId
      ) {
        return yield* profileNotFound(PROVIDER);
      }
      const identity = {
        postId: ctx.content.postId,
        connectionId: ctx.socialProviderId,
        channelId: profile.profileId,
      };
      let state = { ...ctx.providerState };
      if (Object.keys(state).length && !canResumeYouTube(state, identity)) {
        return yield* ambiguousPublish(PROVIDER);
      }
      const persist = ctx.persistProviderState;
      const video = getValidMediaUrls(ctx.content.content[0]?.media ?? []).find(
        (item) => item.mediaType === "VIDEO" && item.url
      );
      if (!(video?.url && persist)) {
        return yield* invalidMedia(
          PROVIDER,
          "YouTube requires a video and durable upload progress"
        );
      }
      const source = {
        url: video.url,
        thumbnailBucketUrl: video.thumbnailBucketUrl,
      };
      const credentials = profile.refreshToken
        ? authorize(profile.refreshToken, profile.profileId)
        : Effect.fail(profileNotFound(PROVIDER));
      let verifiedToken: string | undefined;
      let videoId: string;
      if (validVideoId(state.youtubeVideoId)) {
        videoId = state.youtubeVideoId;
      } else {
        const saved = ctx.content.providerSettings;
        if (
          saved !== undefined &&
          (saved.type !== "YOUTUBE" ||
            saved.socialProviderId !== ctx.socialProviderId ||
            !providerSettingSchema.safeParse(saved).success)
        ) {
          return yield* invalidMedia(
            PROVIDER,
            "Invalid settings for this YouTube channel"
          );
        }
        const issue = youtubeContentIssue(
          ctx.content.content,
          (item) => item.mediaType,
          saved?.settings.ageRestriction
        );
        if (issue) {
          return yield* invalidMedia(PROVIDER, issue);
        }
        const verified = yield* credentials.pipe(
          Effect.mapError((error) =>
            state.youtubeUploadUrl && isDefinitePublishFailure(error)
              ? ambiguousPublish(PROVIDER)
              : error
          )
        );
        verifiedToken = verified;
        const confirmed = yield* Effect.tryPromise({
          try: () => uploadVideo(ctx, source, identity, verified, persist),
          catch: (error) => fromUnknownHttp(PROVIDER, error),
        });
        state = confirmed;
        videoId = confirmed.youtubeVideoId;
      }

      const thumbnailUrl = source.thumbnailBucketUrl;
      if (thumbnailUrl && state.youtubeThumbnailComplete !== true) {
        const result = yield* (
          verifiedToken ? Effect.succeed(verifiedToken) : credentials
        ).pipe(
          Effect.flatMap((token) =>
            Effect.tryPromise({
              try: () =>
                uploadThumbnail(
                  ctx,
                  identity.channelId,
                  videoId,
                  thumbnailUrl,
                  token
                ),
              catch: (error) => fromUnknownHttp(PROVIDER, error),
            })
          ),
          Effect.result
        );
        // Optional thumbnail failure must never replace a confirmed video.
        if (result._tag === "Failure") {
          state.youtubeThumbnailError = result.failure.message;
        }
        state.youtubeThumbnailComplete = true;
        yield* Effect.tryPromise({
          try: () => persist(state),
          catch: (error) => fromUnknownHttp(PROVIDER, error),
        });
      }
      return {
        ...youtubePublication(videoId),
        platformId: ctx.socialProviderId,
        postId: ctx.content.postId,
        postedAt: new Date(),
      };
    }),
};
