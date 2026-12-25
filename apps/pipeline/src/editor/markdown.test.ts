// @vitest-environment jsdom
import { Editor } from "@tiptap/core";
import { describe, expect, it } from "vitest";
import { editorExtensions } from "./extensions.ts";
import { fitsVisualEditor } from "./fits.ts";
import { keepsEverything, readMarkdown } from "./markdown.ts";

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

describe("keepsEverything", () => {
  const survives = (content: string) => {
    const editor = new Editor({
      extensions: editorExtensions(""),
      content,
      contentType: "markdown",
    });
    const result = keepsEverything(editor, content);
    editor.destroy();
    return result;
  };
  it.each([
    "[![Cover](https://x.com/c.png)](https://x.com/article)",
    "<!DOCTYPE html>\n\nhi",
    "a <![CDATA[x]]> b",
    "[a](<https://x.com/a b>)",
    "![a \\] b](https://x.com/i.png)",
  ])("refuses %j, which it would cut", (markdown) => {
    expect(survives(markdown)).toBe(false);
  });
  it.each([
    "# Hook\n\n**Bold** _and_ __more__ ~~x~~\n\n* a\n* b\n\n  c\n\n1) one\n2) two",
    "Title\n===\n\ntext  \nbreak\n\n\n\nend",
    "- a\n\n- b",
    "- [ ] shoot\n  - [x] edit",
    "| A | B |\n|:-:|--:|\n| 1 | **2** |",
    '[a][r] https://x.com/x_y_z\n\n[r]: https://x.com "t"',
    "> a\n> - b\n\n    code\n\n~~~js\nx < 1\n~~~",
    "5 * 3 < 4 & 2 > 1, [HOOK] &copy; snake_case",
    "",
  ])("opens %j, which only changes spelling", (markdown) => {
    expect(survives(markdown)).toBe(true);
  });
});

describe("fitsVisualEditor", () => {
  it("stays quick on text full of unfinished tags and notes", () => {
    const start = performance.now();
    fitsVisualEditor("<a".repeat(100_000));
    fitsVisualEditor("[^a".repeat(60_000));
    expect(performance.now() - start).toBeLessThan(200);
  });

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
