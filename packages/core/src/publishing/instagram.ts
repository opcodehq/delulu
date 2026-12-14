import { type StorySegments, storyContentIssue } from "./story";

export const INSTAGRAM_CAPTION_LIMIT = 2200;
export const INSTAGRAM_MAX_ITEMS = 20;

export function instagramPostIssues(
  text: string,
  types: readonly (string | undefined)[]
) {
  const errors: string[] = [];
  if (text.length > INSTAGRAM_CAPTION_LIMIT) {
    errors.push(
      `Caption exceeds Instagram's ${INSTAGRAM_CAPTION_LIMIT} character limit`
    );
  }
  if (!types.length) {
    errors.push("Instagram requires at least one image or video");
  }
  if (types.length > INSTAGRAM_MAX_ITEMS) {
    errors.push(
      `Instagram supports at most ${INSTAGRAM_MAX_ITEMS} images and videos combined`
    );
  }
  if (types.some((type) => type !== "IMAGE" && type !== "VIDEO")) {
    errors.push(
      "Every Instagram attachment must be an available image or video"
    );
  }
  return errors;
}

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
