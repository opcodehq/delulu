import { isDestinationLink } from "./destination-link";

export interface LinkCard {
  readonly uri: string;
  readonly title: string;
  readonly description?: string;
}

const cardUrl = /^https?:\/\/[^\s/\\?#@]+(?:[/?#][^\s\\]*)?$/i;

export function linkCardIssue(
  card: LinkCard | undefined,
  platform: "LinkedIn" | "Bluesky"
) {
  if (card === undefined) {
    return;
  }
  const titleLimit = platform === "LinkedIn" ? 399 : 200;
  const descriptionLimit = platform === "LinkedIn" ? 4085 : 1000;
  if (
    !card ||
    typeof card.uri !== "string" ||
    card.uri.length > 2048 ||
    !cardUrl.test(card.uri) ||
    !isDestinationLink(card.uri)
  ) {
    return `Enter a ${platform} card URL using HTTP or HTTPS without credentials (up to 2048 characters).`;
  }
  if (
    typeof card.title !== "string" ||
    !card.title.trim() ||
    card.title.length > titleLimit
  ) {
    return `Enter a ${platform} card title of up to ${titleLimit} characters.`;
  }
  if (
    card.description !== undefined &&
    (typeof card.description !== "string" ||
      card.description.length > descriptionLimit)
  ) {
    return `Use up to ${descriptionLimit} characters for the ${platform} card description.`;
  }
}
