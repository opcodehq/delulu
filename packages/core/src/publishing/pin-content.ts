export const PINTEREST_TITLE_LIMIT = 100;
export const PINTEREST_DESCRIPTION_LIMIT = 500;

export function pinterestContentIssue<T>(
  segments: readonly {
    readonly title?: string;
    readonly text: string;
    readonly media: readonly T[];
  }[],
  mediaType: (item: T) => string | undefined | null
) {
  const segment = segments[0];
  const media = segment?.media[0];
  const type = media && mediaType(media)?.toLowerCase();
  if (
    segments.length !== 1 ||
    segment?.media.length !== 1 ||
    (type !== "image" && type !== "video")
  ) {
    return "Pinterest requires exactly one ready image or video in a single segment";
  }
  if ((segment.title?.length ?? 0) > PINTEREST_TITLE_LIMIT) {
    return `Pin titles must be at most ${PINTEREST_TITLE_LIMIT} characters`;
  }
  if (segment.text.length > PINTEREST_DESCRIPTION_LIMIT) {
    return `Description exceeds Pinterest's ${PINTEREST_DESCRIPTION_LIMIT} character limit`;
  }
}
