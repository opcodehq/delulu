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

export const linkedInAudiences = [
  "PUBLIC",
  "LOGGED_IN",
  "CONNECTIONS",
] as const;
export type LinkedInAudience = (typeof linkedInAudiences)[number];
export const linkedInAudienceLabels: Record<LinkedInAudience, string> = {
  PUBLIC: "Anyone",
  LOGGED_IN: "Signed-in LinkedIn members",
  CONNECTIONS: "Connections only",
};
export function isLinkedInAudience(value: unknown): value is LinkedInAudience {
  return linkedInAudiences.some((audience) => audience === value);
}
export const linkedInAudienceIssue = (
  visibility: LinkedInAudience,
  page: boolean
) =>
  page && visibility !== "PUBLIC"
    ? "Restricted posts require a LinkedIn member account. LinkedIn Pages can only publish publicly."
    : undefined;

export const linkedInPollDurations = [
  "ONE_DAY",
  "THREE_DAYS",
  "SEVEN_DAYS",
  "FOURTEEN_DAYS",
] as const;
export interface LinkedInPoll {
  readonly question: string;
  readonly options: readonly string[];
  readonly duration: (typeof linkedInPollDurations)[number];
}
export const linkedInPollLabels: Record<LinkedInPoll["duration"], string> = {
  ONE_DAY: "1 day",
  THREE_DAYS: "3 days",
  SEVEN_DAYS: "7 days",
  FOURTEEN_DAYS: "14 days",
};
export const linkedInPollLimits = {
  minChoices: 2,
  maxChoices: 4,
  maxLength: 30,
  maxQuestion: 140,
} as const;
export function linkedInPollIssue(
  poll: LinkedInPoll | undefined,
  hasCard = false,
  hasMedia = false
) {
  if (poll === undefined) {
    return;
  }
  if (hasCard || hasMedia) {
    return "Remove the article card and attachments to publish a LinkedIn poll.";
  }
  const { minChoices, maxChoices, maxLength, maxQuestion } = linkedInPollLimits;
  if (
    !poll ||
    typeof poll.question !== "string" ||
    !poll.question.trim() ||
    [...poll.question].length > maxQuestion
  ) {
    return "Enter a LinkedIn poll question of up to 140 characters.";
  }
  if (
    !Array.isArray(poll.options) ||
    poll.options.length < minChoices ||
    poll.options.length > maxChoices ||
    poll.options.some(
      (choice) =>
        typeof choice !== "string" ||
        !choice.trim() ||
        [...choice].length > maxLength
    )
  ) {
    return "Enter 2–4 LinkedIn poll choices of up to 30 characters each.";
  }
  if (!linkedInPollDurations.includes(poll.duration)) {
    return "Choose a LinkedIn poll duration of 1, 3, 7 or 14 days.";
  }
}

export const linkedInPostUrn = /^urn:li:(?:share|ugcPost):[1-9][0-9]{0,19}$/;
export const linkedInPostUrl = (urn: string) =>
  "https://www.linkedin.com/feed/update/" + urn;

interface LinkedInContent {
  readonly reshareOf?: string;
  readonly card?: LinkCard;
  readonly poll?: LinkedInPoll;
}
export function linkedInContentIssue(
  { reshareOf, card, poll }: LinkedInContent,
  media: readonly { mediaType?: string | null; altText?: string | null }[] = []
) {
  if (reshareOf !== undefined) {
    if (typeof reshareOf !== "string" || !linkedInPostUrn.test(reshareOf)) {
      return {
        field: "reshareOf",
        message:
          "Enter a LinkedIn post URN such as urn:li:share:6957408550713184256.",
      };
    }
    if (media.length || card !== undefined || poll !== undefined) {
      return {
        field: "reshareOf",
        message:
          "Remove attachments, article cards and polls before resharing a LinkedIn post.",
      };
    }
  }
  const message =
    linkedInPollIssue(poll, Boolean(card), media.length > 0) ??
    linkedInCardIssue(card, media);
  if (message) {
    return { field: poll ? "poll" : "card", message };
  }
}
