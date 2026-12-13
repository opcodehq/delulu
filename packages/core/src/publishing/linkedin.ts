import { type LinkCard, linkCardIssue } from "./link-card";

export function linkedInCardIssue(
  card: LinkCard | undefined,
  media: readonly { mediaType?: string | null; altText?: string | null }[] = []
) {
  if (card === undefined) {
    return;
  }
  const issue = linkCardIssue(card, "LinkedIn");
  if (issue) {
    return issue;
  }
  if (
    media.length > 1 ||
    (media.length && media[0]?.mediaType?.toUpperCase() !== "IMAGE")
  ) {
    return "A LinkedIn article card accepts one optional image. Remove other attachments.";
  }
  if ((media[0]?.altText?.length ?? 0) > 4085) {
    return "Use up to 4085 characters for the LinkedIn thumbnail description.";
  }
}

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
