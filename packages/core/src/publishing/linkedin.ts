// LinkedIn MultiImage posts accept two through twenty images.
export const LINKEDIN_MAX_IMAGES = 20;
export const linkedInImageLimitIssue = (count: number) =>
  count > LINKEDIN_MAX_IMAGES
    ? `LinkedIn supports at most ${LINKEDIN_MAX_IMAGES} images`
    : undefined;

/** Legacy connections may store a full organization URN without an account type. */
export const isLinkedInPage = (
  profileId: string,
  accountType?: string | null
) =>
  accountType === "organization" ||
  profileId.startsWith("urn:li:organization:");

export const linkedInAudienceIssue = (
  visibility: "PUBLIC" | "CONNECTIONS",
  page: boolean
) =>
  page && visibility === "CONNECTIONS"
    ? "Connections-only posts require a LinkedIn member"
    : undefined;
