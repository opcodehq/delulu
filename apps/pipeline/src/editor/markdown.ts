import type { Editor } from "@tiptap/core";

/**
 * The editor escapes defensively: "[HOOK]" becomes "\[HOOK\]" and "<" becomes
 * "&lt;". Agents read this text raw, so drop each kind of escape whenever the
 * document still parses to exactly the same thing without it.
 */
const escapes: readonly [RegExp, string][] = [
  [/\\([[\]])/g, "$1"],
  [/\\([_*])/g, "$1"],
  [/\\([~`#+\-.!|>])/g, "$1"],
  [/&lt;/g, "<"],
  [/&gt;/g, ">"],
  [/&amp;/g, "&"],
];

export const readMarkdown = (editor: Editor): string => {
  const parse = (markdown: string) =>
    JSON.stringify(editor.markdown?.parse(markdown));
  let result = editor.getMarkdown();
  const meaning = parse(result);
  for (const [pattern, replacement] of escapes) {
    const candidate = result.replace(pattern, replacement);
    if (candidate !== result && parse(candidate) === meaning) {
      result = candidate;
    }
  }
  return result.trim();
};

const code = /```[\s\S]*?(?:```|$)|`[^`\n]*`/g;
const unsupported = [
  /^---\r?\n[\s\S]*?\r?\n---/, // front matter
  /<!--|<\/?[a-z][^>]*>/i, // comments and HTML
  /\[\^[^\]]+\]/, // footnotes
];

/**
 * Whether the visual editor can hold this text without losing anything. When
 * it cannot, the source is edited directly.
 */
export const fitsVisualEditor = (markdown: string) => {
  const prose = markdown.replace(code, "");
  return !unsupported.some((pattern) => pattern.test(prose));
};
