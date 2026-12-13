import type { LinkedInMention } from "@delulu/core/publishing/linkedin";

// https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/little-text-format
const reserved = /[|{}@[\]()<>#\\*_~]/g;
const escapeText = (text: string) => text.replace(reserved, "\\$&");

// Match whole whitespace-delimited words. Never interpret a URL fragment,
// numeric issue reference or caller-authored little-text markup as a tag.
const word = /\S+/gu;
const hashtag =
  /^([(“‘"']*)([#＃])(\p{L}[\p{L}\p{N}\p{M}_]*)([)”’"',.!?:;。，！？]*)$/u;

function plainText(text: string, from = 0, to = text.length) {
  return text.slice(from, to).replace(word, (token, offset: number) => {
    // A word touching a mention was not a standalone tag in the original caption.
    if (
      (from > 0 && offset === 0) ||
      (to < text.length && from + offset + token.length === to)
    ) {
      return escapeText(token);
    }
    const match = hashtag.exec(token);
    if (!match) {
      return escapeText(token);
    }
    const [, before, hash, name, after] = match;
    return (
      escapeText(before) +
      "{hashtag|" +
      escapeText(hash) +
      "|" +
      escapeText(name) +
      "}" +
      escapeText(after)
    );
  });
}

// The publisher validates the ordered spans against this caption before upload.
// Only explicit mentions may emit LinkedIn markup.
export function linkedInCommentary(
  text: string,
  mentions?: readonly LinkedInMention[]
) {
  if (!mentions?.length) {
    return plainText(text);
  }
  let cursor = 0;
  let output = "";
  for (const { start, name, urn } of mentions) {
    output +=
      plainText(text, cursor, start) +
      "@[" +
      escapeText(name) +
      "](" +
      urn +
      ")";
    cursor = start + name.length;
  }
  return output + plainText(text, cursor);
}
