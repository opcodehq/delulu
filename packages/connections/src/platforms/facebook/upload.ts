import type { MediaType } from "@delulu/core/publishing/post";
import axios from "axios";
import { Effect } from "effect";
import {
  type ConnectionError,
  fromUnknownHttp,
  invalidMedia,
  mediaProcessingError,
} from "../../errors";
import { facebookMediaId } from "./checkpoint";
import { GRAPH_VERSION, PROVIDER } from "./constants";
export const REQUEST_TIMEOUT = 30_000;
export const graph = (path: string) =>
  `https://graph.facebook.com/${GRAPH_VERSION}/${path}`;

export interface FacebookProfile {
  id: string;
  profileId: string;
  accessToken: string;
  username: string;
}
interface FacebookMediaUploadResponse {
  id: string;
  upload_url?: string;
}
interface FacebookVideoInitResponse {
  videoId: string;
  uploadUrl: string;
}
export const graphOptions = (profile: FacebookProfile) => ({
  timeout: REQUEST_TIMEOUT,
  maxRedirects: 0,
  headers: { Authorization: "Bearer " + profile.accessToken },
});
// ── Photo upload ─────────────────────────────────────────────────────────────

export const uploadPhoto = (
  media: MediaType,
  profile: FacebookProfile
): Effect.Effect<string, ConnectionError> => {
  if (!media.url) {
    return Effect.fail(invalidMedia(PROVIDER, "Media URL is required"));
  }
  return Effect.tryPromise({
    try: () =>
      axios
        .post<FacebookMediaUploadResponse>(
          graph(`${profile.profileId}/photos`),
          {
            url: media.url,
            published: false,
            temporary: false,
            ...(media.altText?.trim()
              ? { alt_text_custom: media.altText }
              : {}),
          },
          graphOptions(profile)
        )
        .then((r) => r.data?.id),
    catch: (e) => fromUnknownHttp(PROVIDER, e),
  }).pipe(
    Effect.flatMap((id) =>
      typeof id === "string" && facebookMediaId.test(id)
        ? Effect.succeed(id)
        : Effect.fail(
            mediaProcessingError(PROVIDER, "Missing or invalid photo ID")
          )
    )
  );
};

// ── Reel (video) upload ──────────────────────────────────────────────────────

export const initializeVideoUpload = (
  profile: FacebookProfile,
  endpoint: "video_reels" | "video_stories"
): Effect.Effect<FacebookVideoInitResponse, ConnectionError> =>
  Effect.gen(function* () {
    const data = yield* Effect.tryPromise({
      try: () =>
        axios
          .post(
            graph(`${profile.profileId}/${endpoint}`),
            {
              upload_phase: "start",
            },
            graphOptions(profile)
          )
          .then((r) => r.data as { video_id?: string; upload_url?: string }),
      catch: (e) => fromUnknownHttp(PROVIDER, e),
    });
    const { video_id: videoId, upload_url: uploadUrl } = data ?? {};
    const uri = typeof uploadUrl === "string" ? URL.parse(uploadUrl) : null;
    if (
      !(
        typeof videoId === "string" &&
        videoId &&
        uploadUrl &&
        uri &&
        uri.origin === "https://rupload.facebook.com" &&
        !uri.username &&
        !uri.password &&
        uri.pathname.endsWith("/" + videoId)
      )
    ) {
      return yield* Effect.fail(
        mediaProcessingError(PROVIDER, "Invalid video upload session")
      );
    }
    return { videoId, uploadUrl };
  });

export const uploadVideoContent = (
  uploadUrl: string,
  videoUrl: string,
  accessToken: string
): Effect.Effect<void, ConnectionError> =>
  Effect.gen(function* () {
    yield* Effect.tryPromise({
      try: async () => {
        const deadline = AbortSignal.timeout(5 * 60_000);
        const source = await fetch(videoUrl, { signal: deadline });
        if (!(source.ok && source.body)) {
          await source.body?.cancel();
          throw new Error(`Video fetch returned ${source.status}`);
        }
        const size = source.headers.get("content-length");
        if (!size) {
          await source.body.cancel();
          throw new Error("Video size unavailable");
        }
        const response = await fetch(uploadUrl, {
          method: "POST",
          redirect: "error",
          body: source.body,
          signal: deadline,
          duplex: "half",
          headers: {
            Authorization: `OAuth ${accessToken}`,
            "content-type": "application/octet-stream",
            file_size: size,
            offset: "0",
          },
        } as RequestInit).catch(async (error) => {
          await source.body?.cancel().catch(() => undefined);
          throw error;
        });
        if (!response.ok) {
          await response.body?.cancel();
          throw new Error(`Video upload returned ${response.status}`);
        }
        const result = (await response.json()) as { success?: boolean };
        if (result?.success !== true) {
          throw new Error("Facebook did not confirm the video upload");
        }
      },
      catch: (error) => fromUnknownHttp(PROVIDER, error),
    });
  });
