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
