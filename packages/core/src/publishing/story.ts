export type StorySegments = readonly {
  readonly text: string;
  readonly media: readonly {
    readonly altText?: string;
    readonly mediaType?: string;
    readonly durationSeconds?: number;
    readonly thumbnailBucketKey?: string;
    readonly thumbnailMediaId?: string;
    readonly thumbnailTimestamp?: number;
  }[];
}[];
export function storyContentIssue(label: string, segments: StorySegments) {
  const segment = segments[0];
  if (segments.length !== 1 || segment?.media.length !== 1) {
    return `Use one image or video for ${label}`;
  }
  if (segment.text.trim()) {
    return `Remove the caption for ${label}`;
  }
  const item = segment.media[0];
  if (
    item.altText?.trim() ||
    item.thumbnailMediaId ||
    item.thumbnailBucketKey ||
    item.thumbnailTimestamp !== undefined
  ) {
    return `Remove alt text and custom covers for ${label}`;
  }
}
