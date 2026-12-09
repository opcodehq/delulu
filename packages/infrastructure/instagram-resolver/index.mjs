import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { parseInstagramMediaUrl, parseInstagramPostUrl } from "./urls.mjs";

const execute = promisify(execFile);
const GATED =
  /login|log in|sign in|private|unavailable|not available|rate.limit|429|403|challenge/i;

export async function resolve(event, run = execute) {
  const parsed = parseInstagramPostUrl(event?.url);
  if (!parsed) {
    return { statusCode: 400, error: "Invalid Instagram link" };
  }
  const canonical = parsed.reelUrl;
  try {
    const { stdout } = await run(
      "/usr/local/bin/yt-dlp",
      [
        "--ignore-config",
        "--no-cache-dir",
        "--no-plugin-dirs",
        "--no-playlist",
        "--dump-single-json",
        "--skip-download",
        "--no-warnings",
        "--socket-timeout",
        "10",
        "--retries",
        "0",
        "--extractor-retries",
        "0",
        "--format",
        "bestaudio[ext=m4a]/best[ext=mp4]",
        "--",
        canonical,
      ],
      { timeout: 40_000, maxBuffer: 2 * 1024 * 1024, killSignal: "SIGKILL" }
    );
    const metadata = JSON.parse(stdout);
    if (metadata.entries || metadata._type === "playlist") {
      return {
        statusCode: 422,
        error: "Multi-item posts are not supported. Use a single video link",
      };
    }
    if (metadata.duration > 600) {
      return {
        statusCode: 413,
        error: "Video exceeds the 10 minute transcription limit",
      };
    }
    if (metadata.filesize > 24 * 1024 * 1024) {
      return {
        statusCode: 413,
        error: "Video exceeds the 24 MB transcription limit",
      };
    }
    const media = parseInstagramMediaUrl(metadata.url);
    if (!media || !["https", "http"].includes(metadata.protocol ?? "https")) {
      return {
        statusCode: 422,
        error: "Instagram did not return downloadable media",
      };
    }
    return { videoUrl: media.href };
  } catch (error) {
    if (error.killed) {
      return { statusCode: 504, error: "Instagram took too long to respond" };
    }
    return GATED.test(error.stderr ?? "")
      ? {
          statusCode: 422,
          error:
            "Instagram requires login or blocked this video. Upload the video or try another public link",
        }
      : { statusCode: 502, error: "Could not resolve this Instagram video" };
  }
}

export const handler = (event) => resolve(event);
