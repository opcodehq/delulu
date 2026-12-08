import { parseInstagramMediaUrl } from "../instagram-resolver/urls.mjs";

export const MAX_MEDIA_BYTES = 24 * 1024 * 1024;

export class TranscriptionMediaError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string
  ) {
    super(message);
  }
}

export function validateMediaUrl(input: string) {
  const url = parseInstagramMediaUrl(input);
  if (!url) {
    throw new TranscriptionMediaError(400, "Invalid Instagram media URL");
  }
  return url;
}

type MediaFetcher = (input: URL, init: RequestInit) => Promise<Response>;

export async function downloadTranscriptionMedia(
  input: string,
  fetcher: MediaFetcher = fetch
) {
  let url = validateMediaUrl(input);
  const signal = AbortSignal.timeout(30_000);
  for (let redirects = 0; redirects <= 3; redirects++) {
    const response = await fetcher(url, { redirect: "manual", signal });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel();
      const location = response.headers.get("location");
      if (!location || redirects === 3) {
        throw new TranscriptionMediaError(502, "Too many media redirects");
      }
      url = validateMediaUrl(new URL(location, url).href);
      continue;
    }
    if (!(response.ok && response.body)) {
      await response.body?.cancel();
      throw new TranscriptionMediaError(
        502,
        "Could not download Instagram media. The link may have expired"
      );
    }
    if (Number(response.headers.get("content-length")) > MAX_MEDIA_BYTES) {
      await response.body.cancel();
      throw new TranscriptionMediaError(
        413,
        "Video exceeds the 24 MB transcription limit"
      );
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = response.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > MAX_MEDIA_BYTES) {
          throw new TranscriptionMediaError(
            413,
            "Video exceeds the 24 MB transcription limit"
          );
        }
        chunks.push(value);
      }
    } finally {
      await reader.cancel();
      reader.releaseLock();
    }
    if (size === 0) {
      throw new TranscriptionMediaError(422, "Instagram returned empty media");
    }
    const isAudio = response.headers.get("content-type")?.startsWith("audio/");
    return new File(chunks, isAudio ? "reel.m4a" : "reel.mp4", {
      type: isAudio ? "audio/mp4" : "video/mp4",
    });
  }
  throw new TranscriptionMediaError(502, "Could not download Instagram media");
}
