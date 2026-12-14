const forbidden = /[<>]/;

export const YOUTUBE_TITLE_LIMIT = 100;
export const YOUTUBE_DESCRIPTION_LIMIT = 5000;

export function youtubeLength(text: string) {
  let length = 0;
  for (const _character of text) {
    length++;
  }
  return length;
}

export function youtubeVideoTitle({
  title,
  text,
}: {
  title?: string;
  text: string;
}) {
  return (
    title?.trim() ||
    Array.from(text.trim()).slice(0, 80).join("") ||
    "Untitled video"
  );
}

export const YOUTUBE_TAG_LIMIT = 500;

export function youtubeTagLength(tags: readonly string[]) {
  return tags.reduce(
    (size, tag) => size + youtubeLength(tag) + (tag.includes(" ") ? 2 : 0),
    Math.max(0, tags.length - 1)
  );
}

interface YouTubeSegment<Media> {
  readonly text: string;
  readonly title?: string;
  readonly tags?: readonly string[];
  readonly media: readonly Media[];
}

export function youtubeContentIssue<Media>(
  segments: readonly YouTubeSegment<Media>[],
  mediaType: (item: Media) => string | undefined,
  ageRestriction?: boolean
) {
  if (ageRestriction) {
    return "YouTube upload cannot apply an age restriction. Remove the target or publish directly on YouTube.";
  }
  const segment = segments[0];
  if (
    segments.length !== 1 ||
    segment?.media.length !== 1 ||
    mediaType(segment.media[0]!) !== "VIDEO"
  ) {
    return "YouTube requires one segment with one video.";
  }
  const { text, title = "", tags = [] } = segment;
  if (youtubeLength(title) > YOUTUBE_TITLE_LIMIT || forbidden.test(title)) {
    return "YouTube titles allow up to 100 characters without angle brackets.";
  }
  if (youtubeLength(text) > YOUTUBE_DESCRIPTION_LIMIT || forbidden.test(text)) {
    return "YouTube descriptions allow up to 5000 characters without angle brackets.";
  }
  if (
    youtubeTagLength(tags) > YOUTUBE_TAG_LIMIT ||
    tags.some((tag) => !tag.trim())
  ) {
    return "Use non-empty YouTube tags totaling at most 500 characters including separators and quotes.";
  }
}

export const youtubeRegionPattern = /^[A-Z]{2}$/;
export const youtubeCategoryIdPattern = /^[1-9][0-9]{0,9}$/;
