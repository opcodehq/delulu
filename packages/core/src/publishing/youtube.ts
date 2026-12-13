const forbidden = /[<>]/;

interface YouTubeSegment {
  readonly text: string;
  readonly title?: string;
  readonly tags?: readonly string[];
  readonly media: readonly unknown[];
}

export function youtubeContentIssue(
  segments: readonly YouTubeSegment[],
  ageRestriction?: boolean
) {
  if (ageRestriction) {
    return "YouTube upload cannot apply an age restriction. Remove the target or publish directly on YouTube.";
  }
  const segment = segments[0];
  if (segments.length !== 1 || segment?.media.length !== 1) {
    return "YouTube requires one segment with one video.";
  }
  const { text, title = "", tags = [] } = segment;
  if (Array.from(title).length > 100 || forbidden.test(title)) {
    return "YouTube titles allow up to 100 characters without angle brackets.";
  }
  if (Array.from(text).length > 5000 || forbidden.test(text)) {
    return "YouTube descriptions allow up to 5000 characters without angle brackets.";
  }
  const length = tags.reduce(
    (size, tag) => size + Array.from(tag).length + (tag.includes(" ") ? 2 : 0),
    Math.max(0, tags.length - 1)
  );
  if (length > 500 || tags.some((tag) => !tag.trim())) {
    return "Use non-empty YouTube tags totaling at most 500 characters including separators and quotes.";
  }
}

export const youtubeRegionPattern = /^[A-Z]{2}$/;
export const youtubeCategoryIdPattern = /^[1-9][0-9]{0,9}$/;
