/** LinkedIn provider display name (used in error `provider` fields). */
export const PROVIDER = "LinkedIn";

/**
 * LinkedIn REST API version in YYYYMM format. LinkedIn supports each monthly
 * version for one year; keep this aligned with the current official docs.
 */
export const LINKEDIN_VERSION = "202607";

/** Video upload chunk size (4MB each). */
export const VIDEO_CHUNK_BYTES = 4 * 1024 * 1024;

/** Video processing poll config (30 attempts × 10s = 5 minutes). */
export const VIDEO_POLL_MAX_ATTEMPTS = 30;
export const VIDEO_POLL_INTERVAL_MS = 10_000;

export const linkedinHeaders = (accessToken: string) => ({
  Authorization: `Bearer ${accessToken}`,
  "Content-Type": "application/json",
  "LinkedIn-Version": LINKEDIN_VERSION,
  "X-Restli-Protocol-Version": "2.0.0",
});
