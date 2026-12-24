// @vitest-environment jsdom
import { Editor } from "@tiptap/core";
import { describe, expect, it } from "vitest";
import { editorExtensions } from "./extensions.ts";
import { fitsVisualEditor, readMarkdown } from "./markdown.ts";

const roundTrip = (content: string) => {
  const editor = new Editor({
    extensions: editorExtensions(""),
    content,
    contentType: "markdown",
  });
  const result = readMarkdown(editor);
  editor.destroy();
  return result;
};

describe("editing keeps scripts intact", () => {
  it.each([
    ["stage directions", "[HOOK] 0:00–0:03\n(cut to b-roll) *pause*"],
    ["symbols", "5 * 3 < 4 & 2 > 1, snake_case #tag @me $100"],
    ["line-by-line scripts", "Say this.\nThen this.\n\nThen stop."],
    [
      "structure",
      "# Hook\n\n**Bold** and [link](https://x.com/a?b=1&c=2)\n\n- a\n- b\n  - c\n\n1. one\n2. two\n\n> quote\n\n---\n\nend",
    ],
    ["checklists", "- [ ] shoot\n- [x] edit"],
    ["images", "![Cover](https://x.com/i.png)\n\ntext"],
    ["code", "```js\nconst a = 1 < 2;\n\nb\n```"],
    ["literal asterisks", "\\*literal\\* and [text](not a link"],
    ["placeholders", "Hey [name], use [CTA](https://x.com)"],
  ])("%s", (_name, markdown) => {
    expect(roundTrip(markdown)).toBe(markdown);
  });

  it("is stable for tables after the first save", () => {
    const once = roundTrip("| Time | Shot |\n|---|---|\n| 0:00 | [face] |");
    expect(once).toContain("[face]");
    expect(roundTrip(once)).toBe(once);
  });
});

describe("fitsVisualEditor", () => {
  it.each([
    ["---\ntitle: x\n---\n\nbody", false],
    ["<!-- note -->", false],
    ["hello <b>bold</b>", false],
    ["note[^1]", false],
    ["2 < 3 and 4 > 3", true],
    ["`<div>` in code", true],
    ["Intro\n\n---\n\nOutro", true],
  ])("%j → %s", (markdown, expected) => {
    expect(fitsVisualEditor(markdown)).toBe(expected);
  });
});
