// The composer uses the video caption limit for posts shared across formats.
export const TIKTOK_CAPTION_LIMIT = 2200;
export const TIKTOK_PHOTO_TITLE_LIMIT = 90;
export const TIKTOK_MAX_PHOTOS = 35;

export function tikTokMediaIssues(
  text: string,
  types: readonly (string | undefined)[]
) {
  const errors: string[] = [];
  if (text.length > TIKTOK_CAPTION_LIMIT) {
    errors.push(
      `Caption exceeds TikTok's ${TIKTOK_CAPTION_LIMIT} character limit`
    );
  }
  let videos = 0;
  let photos = 0;
  for (const type of types) {
    if (type === "VIDEO") {
      videos++;
    }
    if (type === "IMAGE") {
      photos++;
    }
  }
  if (!types.length) {
    errors.push("TikTok requires a video or at least one photo");
  } else if (videos + photos !== types.length) {
    errors.push("Every TikTok attachment must be an available photo or video");
  }
  if (videos > 1) {
    errors.push("TikTok supports only one video per post");
  }
  if (photos > TIKTOK_MAX_PHOTOS) {
    errors.push(`TikTok supports at most ${TIKTOK_MAX_PHOTOS} photos per post`);
  }
  if (videos && photos) {
    errors.push("TikTok does not support mixing photos and video");
  }
  return errors;
}

export function tikTokAudienceIssue(settings: {
  privacy: string;
  promotionContent: string;
}) {
  if (
    settings.privacy === "SELF_ONLY" &&
    (settings.promotionContent === "PAID" ||
      settings.promotionContent === "BOTH")
  ) {
    return "Paid partnerships cannot have privacy level set to 'Only me'";
  }
}

export function tikTokPhotoTitleIssue(title: string | undefined) {
  if ((title?.trim().length ?? 0) > TIKTOK_PHOTO_TITLE_LIMIT) {
    return `Photo titles must be at most ${TIKTOK_PHOTO_TITLE_LIMIT} characters`;
  }
}

export function tikTokSubmissionIssue(
  segment: { text: string; title?: string } | undefined,
  types: readonly (string | undefined)[],
  settings?: { privacy: string; promotionContent: string }
) {
  return (
    (settings && tikTokAudienceIssue(settings)) ??
    tikTokMediaIssues(segment?.text ?? "", types)[0] ??
    (types[0] === "IMAGE" ? tikTokPhotoTitleIssue(segment?.title) : undefined)
  );
}
