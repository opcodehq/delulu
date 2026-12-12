import { type StorySegments, storyContentIssue } from "./story";

interface StorySettings {
  readonly shareToStory: boolean;
  readonly shareToFeed: boolean;
  readonly trialReels: boolean;
}

export function instagramStoryIssue(
  settings: StorySettings | undefined,
  segments: StorySegments
): string | undefined {
  if (!settings?.shareToStory) {
    return;
  }
  if (settings.shareToFeed || settings.trialReels) {
    return "Choose either an Instagram Story or a feed post or Reel";
  }
  return storyContentIssue("an Instagram Story", segments);
}
