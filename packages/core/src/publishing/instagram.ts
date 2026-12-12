interface StorySettings {
  readonly shareToStory: boolean;
  readonly shareToFeed: boolean;
  readonly trialReels: boolean;
}

export function instagramStoryIssue(
  settings: StorySettings | undefined,
  segments: readonly {
    readonly text: string;
    readonly media: readonly {
      readonly altText?: string;
      readonly thumbnailMediaId?: string;
      readonly thumbnailTimestamp?: number;
    }[];
  }[]
): string | undefined {
  if (!settings?.shareToStory) {
    return;
  }
  if (settings.shareToFeed || settings.trialReels) {
    return "Choose either an Instagram Story or a feed post or Reel";
  }
  const segment = segments[0];
  if (segments.length !== 1 || segment?.media.length !== 1) {
    return "Use one image or video for an Instagram Story";
  }
  if (segment.text.trim()) {
    return "Remove the caption for an Instagram Story";
  }
  const item = segment.media[0];
  if (
    item.altText?.trim() ||
    item.thumbnailMediaId ||
    item.thumbnailTimestamp !== undefined
  ) {
    return "Remove alt text and custom covers for an Instagram Story";
  }
}
