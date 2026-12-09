import { parseInstagramPostUrl } from "../instagram-resolver/urls.mjs";

export class TranscriptionInputError extends Error {}

export function parseInstagramUrl(input: unknown) {
  const parsed = parseInstagramPostUrl(input);
  if (!parsed) {
    throw new TranscriptionInputError(
      "Provide an HTTPS Instagram Reel or video post link"
    );
  }
  return parsed;
}

export function parseTranscriptionRequest(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TranscriptionInputError("Expected a JSON object");
  }
  const body = value as Record<string, unknown>;
  const parsed = parseInstagramUrl(body.url ?? body.reelUrl);
  if (body.reelId !== undefined && body.reelId !== parsed.reelId) {
    throw new TranscriptionInputError(
      "Reel ID does not match the Instagram URL"
    );
  }
  if (body.videoUrl !== undefined && typeof body.videoUrl !== "string") {
    throw new TranscriptionInputError("Invalid media URL");
  }
  return { ...parsed, videoUrl: body.videoUrl as string | undefined };
}
