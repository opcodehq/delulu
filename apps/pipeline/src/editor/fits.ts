const code = /```[\s\S]*?(?:```|$)|`[^`\n]*`/g;
const frontMatter = /^---\r?\n[\s\S]*?\r?\n---/;
const footnote = /\[\^[^\][]+\]/;
const tag = /<[a-z/!?]/i;

/**
 * A quick check, on every keystroke, for text the visual editor cannot hold.
 * The editor checks the rest itself when it opens a text.
 */
export const fitsVisualEditor = (markdown: string) => {
  const prose = markdown.replace(code, "");
  // One look for ">" after the first tag, however many are left open.
  const start = prose.search(tag);
  const hasHtml = start >= 0 && prose.includes(">", start);
  return !(hasHtml || frontMatter.test(prose) || footnote.test(prose));
};
