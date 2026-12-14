import { z } from "zod";
import { strongMediaEtag } from "../../remote-media";
import { MAX_FILE_SIZE } from "./constants";

const videoIdPattern = /^[a-zA-Z0-9_-]+$/;
export const validVideoId = (id: unknown): id is string =>
  typeof id === "string" && videoIdPattern.test(id);

export function validUploadSession(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    value.trim() !== value ||
    !URL.canParse(value)
  ) {
    return false;
  }
  const url = new URL(value);
  return (
    url.origin === "https://www.googleapis.com" &&
    !url.username &&
    !url.password &&
    url.pathname.startsWith("/upload/") &&
    !url.hash
  );
}

const binding = z.strictObject({
  postId: z.string().min(1),
  connectionId: z.string().min(1),
  channelId: z.string().min(1),
});
export type YouTubeBinding = z.infer<typeof binding>;

// Session cleanup retains unrelated metadata. A session with a worker
// outcome or thumbnail progress is not a resumable partial upload.
const upload = z.object({
  executionOutcome: z.never().optional(),
  youtubeThumbnailComplete: z.never().optional(),
  youtubeThumbnailError: z.never().optional(),
  youtubeUploadUrl: z.string().refine(validUploadSession),
  youtubeUploadEtag: z.string().regex(strongMediaEtag).optional(),
  youtubeUploadSize: z.number().int().positive().max(MAX_FILE_SIZE).optional(),
  youtubeBinding: binding.optional(),
});
const video = z.strictObject({
  youtubeVideoId: z.string().regex(videoIdPattern),
  youtubeThumbnailComplete: z.boolean().optional(),
  youtubeThumbnailError: z.string().optional(),
  youtubeBinding: binding.optional(),
});

export function canResumeYouTube(
  state: Record<string, unknown>,
  expected?: YouTubeBinding
) {
  const saved =
    "youtubeVideoId" in state
      ? video.safeParse(state).data
      : upload.safeParse(state).data;
  if (
    !saved ||
    ("youtubeUploadEtag" in state && !("youtubeUploadSize" in state))
  ) {
    return false;
  }
  // Existing uploads predate the binding. They still require a live channel
  // check before any upload or thumbnail request.
  const owner = saved.youtubeBinding;
  if (!owner) {
    return !("youtubeUploadSize" in state || "youtubeBinding" in state);
  }
  return (
    !expected ||
    (owner.channelId === expected.channelId &&
      owner.connectionId === expected.connectionId &&
      owner.postId === expected.postId)
  );
}

export const youtubePublication = (videoId: string) => ({
  platformPostId: videoId,
  platformPostUrl: `https://www.youtube.com/watch?v=${videoId}`,
});

// A saved upload session still needs a probe. Only a confirmed video tied to
// this exact post and destination can close the target without the publisher.
export function confirmedYouTubePublication(
  state: Record<string, unknown>,
  expected: YouTubeBinding,
  terminal: boolean
) {
  if (
    !(
      "youtubeBinding" in state &&
      validVideoId(state.youtubeVideoId) &&
      canResumeYouTube(state, expected)
    ) ||
    (!terminal && state.youtubeThumbnailComplete !== true)
  ) {
    return;
  }
  return youtubePublication(state.youtubeVideoId);
}
