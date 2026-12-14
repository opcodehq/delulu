import { type StorySegments, storyContentIssue } from "./story";

interface InstagramSettings {
  readonly shareToStory: boolean;
  readonly shareToFeed: boolean;
  readonly trialReels: boolean;
}

export function instagramContentIssue(
  settings: InstagramSettings | undefined,
  segments: StorySegments,
  mediaType: string | null | undefined = segments[0]?.media[0]?.mediaType
): string | undefined {
  if (!settings?.shareToStory) {
    if (
      settings?.trialReels &&
      (segments.length !== 1 ||
        segments[0]?.media.length !== 1 ||
        mediaType?.toUpperCase() !== "VIDEO")
    ) {
      return "Attach a single video or turn off Trial Reel";
    }
    return;
  }
  if (settings.shareToFeed || settings.trialReels) {
    return "Choose either an Instagram Story or a feed post or Reel";
  }
  return storyContentIssue("an Instagram Story", segments);
}
