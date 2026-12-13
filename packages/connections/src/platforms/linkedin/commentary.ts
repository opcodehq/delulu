// https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/little-text-format
const reserved = /[|{}@[\]()<>#\\*_~]/g;
const escapeText = (text: string) => text.replace(reserved, "\\$&");

// Match whole whitespace-delimited words. Never interpret a URL fragment,
// numeric issue reference or caller-authored little-text markup as a tag.
const word = /\S+/gu;
const hashtag =
  /^([(“‘"']*)([#＃])(\p{L}[\p{L}\p{N}\p{M}_]*)([)”’"',.!?:;。，！？]*)$/u;

export function linkedInCommentary(text: string): string {
  return text.replace(word, (token) => {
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
