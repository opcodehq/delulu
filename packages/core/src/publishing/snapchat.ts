// The Worker reads bounded ranges and Snap accepts at most 35 parts per media object.
export const snapchatPartBytes = 8 * 1024 * 1024;
export const spotlightLimits = {
  minDuration: 5,
  maxDuration: 300,
  maxFileSize: 35 * snapchatPartBytes,
  maxDescription: 160,
  allowedFormats: ["video/mp4"],
} as const;
export const spotlightLocale = /^[a-z]{2}_[A-Z]{2}$/;

export const spotlightLength = (text: string) => Array.from(text).length;

export function spotlightFileValid(mimeType: string, bytes: number) {
  return (
    mimeType === spotlightLimits.allowedFormats[0] &&
    Number.isSafeInteger(bytes) &&
    bytes > 0 &&
    bytes <= spotlightLimits.maxFileSize
  );
}

export function spotlightDurationValid(seconds: number) {
  return (
    Number.isFinite(seconds) &&
    seconds >= spotlightLimits.minDuration &&
    seconds <= spotlightLimits.maxDuration
  );
}

export function spotlightErrors(
  text: string,
  media: readonly { mediaType: string; durationSeconds?: number }[]
) {
  const errors: string[] = [];
  const video = media[0];
  if (media.length !== 1 || video?.mediaType !== "VIDEO") {
    errors.push("Spotlight requires one MP4 video");
  }
  const seconds = video?.durationSeconds;
  if (seconds !== undefined && !spotlightDurationValid(seconds)) {
    errors.push("Spotlight videos must be 5 to 300 seconds long");
  }
  if (spotlightLength(text) > spotlightLimits.maxDescription) {
    errors.push("Spotlight descriptions can contain up to 160 characters");
  }
  return errors;
}
