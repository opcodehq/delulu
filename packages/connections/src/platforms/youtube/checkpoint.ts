import { z } from "zod";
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

export function canResumeYouTube(
  state: Record<string, unknown>,
  expected?: YouTubeBinding
) {
  if (
    "youtubeUploadSize" in state &&
    (!("youtubeBinding" in state && "youtubeUploadUrl" in state) ||
      typeof state.youtubeUploadSize !== "number" ||
      !Number.isSafeInteger(state.youtubeUploadSize) ||
      state.youtubeUploadSize <= 0 ||
      state.youtubeUploadSize > MAX_FILE_SIZE)
  ) {
    return false;
  }
  // Existing uploads predate the binding. They still require a live channel
  // check before any upload or thumbnail request.
  if ("youtubeBinding" in state) {
    const saved = binding.safeParse(state.youtubeBinding).data;
    if (
      !saved ||
      (expected &&
        (saved.channelId !== expected.channelId ||
          saved.connectionId !== expected.connectionId ||
          saved.postId !== expected.postId))
    ) {
      return false;
    }
  }
  return "youtubeVideoId" in state
    ? !("youtubeUploadUrl" in state) && validVideoId(state.youtubeVideoId)
    : validUploadSession(state.youtubeUploadUrl);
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
