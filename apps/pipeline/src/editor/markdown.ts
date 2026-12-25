import type { Editor } from "@tiptap/core";
import { Marked } from "marked";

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

const parser = new Marked({ gfm: true });
/** What a document looks like, apart from spacing and paragraphs in lists. */
const rendered = (markdown: string) =>
  parser
    .parse(markdown, { async: false })
    .replace(/<\/?p>/g, " ")
    .replace(/\s+/g, " ")
    .replace(/ ?(<[^>]*>) ?/g, "$1")
    .trim();

/**
 * Whether the editor still holds everything in the text it was given. It drops
 * what its blocks cannot express, such as the link around an image.
 */
export const keepsEverything = (editor: Editor, markdown: string) =>
  rendered(readMarkdown(editor)) === rendered(markdown);
