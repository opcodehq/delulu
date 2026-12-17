export const reportsImpressions = (platform?: string) =>
  platform === "GOOGLE_BUSINESS" ||
  platform === "PINTEREST" ||
  platform === "LINKEDIN" ||
  platform === "TWITTER";

export const reportsDeliveryInteractions = (platform?: string) =>
  platform === "BLUESKY" || platform === "FARCASTER";
