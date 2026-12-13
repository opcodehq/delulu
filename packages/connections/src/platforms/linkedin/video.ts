import { z } from "zod";
import { apiError, invalidMedia, mediaProcessingError } from "../../errors";
import { inspectMedia, readMediaRange } from "../../remote-media";
import { PROVIDER, VIDEO_CHUNK_BYTES } from "./constants";

const MAX_COVER_BYTES = 8 * 1024 * 1024;
const uploadUrl = z
  .string()
  .url()
  .refine((value) => {
    if (!URL.canParse(value)) {
      return false;
    }
    const url = new URL(value);
    return (
      url.origin === "https://www.linkedin.com" &&
      !url.username &&
      !url.password &&
      !url.hash &&
      (url.pathname.startsWith("/dms-uploads/") ||
        url.pathname.startsWith("/dms-mpf-uploads/"))
    );
  });
const registration = z.object({
  video: z.string().regex(/^urn:li:video:[A-Za-z0-9_-]+$/),
  uploadToken: z.string(),
  uploadInstructions: z
    .array(
      z.object({
        uploadUrl,
        firstByte: z.number().int().nonnegative(),
        lastByte: z.number().int().nonnegative(),
      })
    )
    .min(1),
  thumbnailUploadUrl: uploadUrl.nullish(),
});

// Upload URLs carry their own authorization. Only the REST calls use the member token.
async function put(
  url: string,
  bytes: Uint8Array<ArrayBuffer>,
  thumbnail = false
) {
  const response = await fetch(url, {
    method: "PUT",
    redirect: "error",
    credentials: "omit",
    signal: AbortSignal.timeout(60_000),
    headers: {
      "content-type": "application/octet-stream",
      ...(thumbnail ? { "media-type-family": "STILLIMAGE" } : {}),
    },
    body: bytes,
  });
  await response.body?.cancel();
  if (response.status !== (thumbnail ? 201 : 200)) {
    throw apiError(
      PROVIDER,
      response.status,
      thumbnail ? "Video thumbnail upload failed" : "Video part upload failed"
    );
  }
  return response.headers.get("etag");
}

export async function uploadVideoParts(
  raw: unknown,
  source: { url: string; size: number },
  coverUrl?: string
) {
  const parsed = registration.safeParse(raw);
  if (!parsed.success) {
    throw mediaProcessingError(PROVIDER, "Invalid video upload instructions");
  }
  const { video, uploadToken, uploadInstructions, thumbnailUploadUrl } =
    parsed.data;
  if (coverUrl && !thumbnailUploadUrl) {
    throw mediaProcessingError(PROVIDER, "Missing thumbnail upload URL");
  }
  let next = 0;
  const destinations = new Set<string>();
  for (const part of uploadInstructions) {
    if (
      part.firstByte !== next ||
      part.lastByte < next ||
      part.lastByte - next >= VIDEO_CHUNK_BYTES ||
      part.firstByte >= source.size ||
      destinations.has(part.uploadUrl) ||
      part.uploadUrl === thumbnailUploadUrl
    ) {
      throw mediaProcessingError(
        PROVIDER,
        "Invalid video part range or destination"
      );
    }
    destinations.add(part.uploadUrl);
    next = part.lastByte + 1;
  }
  if (next < source.size) {
    throw mediaProcessingError(
      PROVIDER,
      "Incomplete video upload instructions"
    );
  }
  const cover = coverUrl ? await inspectMedia(coverUrl) : undefined;
  if (
    cover &&
    (!cover.mimeType.toLowerCase().startsWith("image/") ||
      cover.size > MAX_COVER_BYTES)
  ) {
    throw invalidMedia(
      PROVIDER,
      "Select a video thumbnail image of 8 MiB or less"
    );
  }
  const uploadedPartIds: string[] = [];
  for (const part of uploadInstructions) {
    const bytes = await readMediaRange(
      source.url,
      part.firstByte,
      Math.min(part.lastByte, source.size - 1)
    );
    const id = await put(part.uploadUrl, bytes);
    if (!id?.trim()) {
      throw mediaProcessingError(PROVIDER, "Missing uploaded part ID");
    }
    uploadedPartIds.push(id);
  }
  if (cover && thumbnailUploadUrl) {
    const bytes = await readMediaRange(
      cover.url,
      0,
      cover.size - 1,
      MAX_COVER_BYTES
    );
    await put(thumbnailUploadUrl, bytes, true);
  }
  return { video, uploadToken, uploadedPartIds };
}
