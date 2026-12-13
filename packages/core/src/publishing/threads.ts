import { isDestinationLink } from "./destination-link";

export const threadsReplyChoices = [
  "everyone",
  "following",
  "mentioned",
  "followers",
] as const;
export const threadsReplyLabels = {
  everyone: "Everyone",
  following: "Profiles you follow",
  mentioned: "Mentioned only",
  followers: "Your followers",
} satisfies Record<(typeof threadsReplyChoices)[number], string>;

const invalidTopic = /[.&\p{Cc}]/u;
export function threadsTopicIssue(topic?: string) {
  if (
    topic !== undefined &&
    (typeof topic !== "string" ||
      !topic ||
      topic.trim() !== topic ||
      [...topic].length > 50 ||
      invalidTopic.test(topic))
  ) {
    return "Use 1–50 characters without periods, ampersands or surrounding spaces for the Threads topic.";
  }
}

export function threadsPreviewIssue(link?: string, hasMedia = false) {
  if (link === undefined) {
    return;
  }
  if (
    typeof link !== "string" ||
    !link ||
    link.trim() !== link ||
    !isDestinationLink(link)
  ) {
    return "Enter an HTTP or HTTPS preview link without credentials.";
  }
  if (hasMedia) {
    return "A Threads preview link requires a text-only first post. Remove the link or the media.";
  }
}
