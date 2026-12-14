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
export const LINKEDIN_CHARACTER_LIMIT = 3000;

export function linkedInUploadSizeIssue(type: string, bytes: number) {
  if (type === "DOCUMENT" && bytes > 100 * 1024 * 1024) {
    return "Document exceeds 100MB";
  }
  if (type === "VIDEO") {
    if (bytes < 75 * 1024) {
      return `Video file too small: ${bytes} bytes (minimum 75KB)`;
    }
    if (bytes > 500 * 1024 * 1024) {
      return `Video file too large: ${(bytes / 1024 / 1024).toFixed(2)}MB (maximum 500MB)`;
    }
  }
}

export function linkedInCommentaryIssue(text: string) {
  if (text.length > LINKEDIN_CHARACTER_LIMIT) {
    return `Post exceeds LinkedIn's ${LINKEDIN_CHARACTER_LIMIT} character limit`;
  }
}

export function linkedInMediaIssue(
  media: readonly { mediaType?: string; sizeBytes?: number | string }[]
) {
  if (media.length > LINKEDIN_MAX_IMAGES) {
    return `LinkedIn supports at most ${LINKEDIN_MAX_IMAGES} images`;
  }
  const type = media[0]?.mediaType?.toUpperCase();
  for (const attachment of media) {
    const kind = attachment.mediaType?.toUpperCase();
    if (kind !== "VIDEO" && kind !== "IMAGE" && kind !== "DOCUMENT") {
      return "Choose a ready LinkedIn attachment from this workspace";
    }
    if (kind !== type) {
      return "LinkedIn does not support mixing images, videos, and documents";
    }
  }
  if (type && type !== "IMAGE" && media.length > 1) {
    return `LinkedIn supports only one ${type.toLowerCase()} per post`;
  }
  const size = media[0]?.sizeBytes;
  if (type && size !== undefined) {
    return linkedInUploadSizeIssue(type, Number(size));
  }
}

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

export interface LinkedInMention {
  /** Zero-based UTF-16 index in the unescaped caption. */
  readonly start: number;
  readonly name: string;
  readonly urn: string;
}

export const linkedInMentionUrn =
  /^urn:li:(?:person:[A-Za-z0-9_-]{1,128}|organization:[1-9][0-9]{0,19})$/;
const invalidMentionName = /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u;

export function linkedInMentionIssue(
  mentions: readonly LinkedInMention[] | undefined,
  text?: string
) {
  if (mentions === undefined) {
    return;
  }
  if (!(Array.isArray(mentions) && mentions.length)) {
    return "Add a LinkedIn mention or remove the mentions list.";
  }
  let end = 0;
  for (const mention of mentions) {
    if (
      !mention ||
      typeof mention.urn !== "string" ||
      !linkedInMentionUrn.test(mention.urn)
    ) {
      return "Enter a LinkedIn person or organization URN.";
    }
    const { name, start } = mention;
    if (
      typeof name !== "string" ||
      !name ||
      name.trim() !== name ||
      invalidMentionName.test(name)
    ) {
      return "Use the exact LinkedIn name without surrounding spaces or line breaks.";
    }
    if (!Number.isSafeInteger(start) || start < end) {
      return "Order LinkedIn mentions by their starting positions without overlaps.";
    }
    end = start + name.length;
    if (
      !Number.isSafeInteger(end) ||
      (text !== undefined && text.slice(start, end) !== name)
    ) {
      return "A LinkedIn mention no longer matches the caption. Select the name again or remove the mention.";
    }
  }
}

interface LinkedInContent {
  readonly mentions?: readonly LinkedInMention[];
  readonly reshareOf?: string;
  readonly card?: LinkCard;
  readonly poll?: LinkedInPoll;
}
export function linkedInContentIssue(
  { reshareOf, card, poll, mentions }: LinkedInContent,
  media: readonly { mediaType?: string | null; altText?: string | null }[] = [],
  text?: string
) {
  const issue = linkedInMentionIssue(mentions, text);
  if (issue) {
    return { field: "mentions", message: issue };
  }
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
