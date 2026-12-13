interface CoverReference {
  readonly id: string;
  readonly thumbnailMediaId?: string;
  readonly thumbnailTimestamp?: number;
}
interface CoverMedia {
  readonly mediaType: string;
  readonly durationSeconds: number | string | null;
}
export function hasVideoCover(reference: CoverReference) {
  return (
    reference.thumbnailMediaId !== undefined ||
    reference.thumbnailTimestamp !== undefined
  );
}

export function videoCoverIssue(
  reference: CoverReference,
  media: ReadonlyMap<string, CoverMedia>
) {
  if (!hasVideoCover(reference)) {
    return;
  }
  const video = media.get(reference.id);
  if (video?.mediaType.toLowerCase() !== "video") {
    return "Choose a ready video from this workspace before setting a cover";
  }
  const { thumbnailMediaId, thumbnailTimestamp } = reference;
  if (
    thumbnailMediaId !== undefined &&
    media.get(thumbnailMediaId)?.mediaType.toLowerCase() !== "image"
  ) {
    return "Choose a ready cover image from this workspace";
  }
  if (
    thumbnailTimestamp !== undefined &&
    (!Number.isFinite(thumbnailTimestamp) ||
      thumbnailTimestamp < 0 ||
      !Number.isSafeInteger(Math.floor(thumbnailTimestamp * 1000)) ||
      (video.durationSeconds !== null &&
        thumbnailTimestamp >= Number(video.durationSeconds)))
  ) {
    return "Choose a video frame at or after zero and before the video ends";
  }
}

// A generated preview is only a fallback. Sending one alongside an explicit
// frame causes providers that prefer cover URLs to ignore the selected time.
export function videoCoverUrl(
  customUrl: string | undefined,
  timestamp: number | undefined,
  previews: unknown
) {
  if (customUrl || timestamp !== undefined) {
    return customUrl;
  }
  return Array.isArray(previews) &&
    typeof previews[0] === "string" &&
    previews[0]
    ? previews[0]
    : undefined;
}
