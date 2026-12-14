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

export const THREADS_CAPTION_LIMIT = 500;
export const THREADS_CAROUSEL_LIMIT = 20;

export function threadsSegmentIssue(
  text: string,
  mediaTypes: readonly (string | undefined)[]
) {
  if (text.length > THREADS_CAPTION_LIMIT) {
    return `Text exceeds Threads' ${THREADS_CAPTION_LIMIT} character limit`;
  }
  if (!(text.trim() || mediaTypes.length)) {
    return "A Threads post needs text or media";
  }
  if (mediaTypes.length > THREADS_CAROUSEL_LIMIT) {
    return `Threads supports at most ${THREADS_CAROUSEL_LIMIT} media items`;
  }
  for (const mediaType of mediaTypes) {
    const kind = mediaType?.toUpperCase();
    if (kind === "DOCUMENT") {
      return "Threads does not support documents";
    }
    if (kind !== "IMAGE" && kind !== "VIDEO") {
      return "Choose ready Threads images or videos from this workspace";
    }
  }
}

export function threadsSequenceIssue<T>(
  segments: readonly { readonly text: string; readonly media: readonly T[] }[],
  typeOf: (item: T) => string | undefined
) {
  for (const [index, segment] of segments.entries()) {
    const issue = threadsSegmentIssue(segment.text, segment.media.map(typeOf));
    if (issue) {
      return segments.length === 1 ? issue : `Post ${index + 1}: ${issue}`;
    }
  }
}
