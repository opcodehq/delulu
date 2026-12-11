import { describe, expect, it } from "vitest";
import { MediaId, makeId } from "../kernel/ids";
import type { ArticleDocument } from "./content";
import {
  comparableText,
  renderArticleHtml,
  renderArticleRicos,
} from "./content-renderer";

const image = makeId(MediaId);
const document: ArticleDocument = {
  version: 1,
  blocks: [
    {
      type: "heading",
      level: 2,
      children: [{ type: "text", text: "Hello <world>", marks: ["bold"] }],
    },
    {
      type: "paragraph",
      children: [
        { type: "text", text: "Read ", marks: ["italic"] },
        { type: "link", text: "this", href: "https://example.com/?a=1&b=2" },
      ],
    },
    { type: "quote", children: [{ type: "text", text: "Quoted" }] },
    { type: "list", ordered: true, items: [[{ type: "text", text: "One" }]] },
    { type: "code", text: "const a = 1;" },
    {
      type: "image",
      media: { id: image, altText: "Cover" },
      caption: "Caption",
    },
  ],
};
const resolve = () => "https://cdn.example/cover.png";

describe("Ricos rendering for Wix rich content", () => {
  it("maps every block and inline mark to Ricos nodes with stable identifiers", () => {
    const { nodes } = renderArticleRicos(document, resolve);
    expect(nodes.map((node) => node.type)).toEqual([
      "HEADING",
      "PARAGRAPH",
      "BLOCKQUOTE",
      "ORDERED_LIST",
      "CODE_BLOCK",
      "IMAGE",
      "PARAGRAPH",
    ]);
    expect(nodes[0]).toMatchObject({
      headingData: { level: 2 },
      nodes: [
        {
          type: "TEXT",
          textData: {
            text: "Hello <world>",
            decorations: [{ type: "BOLD", fontWeightValue: 700 }],
          },
        },
      ],
    });
    expect(nodes[1]?.nodes[1]).toMatchObject({
      textData: {
        text: "this",
        decorations: [
          {
            type: "LINK",
            linkData: {
              link: { url: "https://example.com/?a=1&b=2", target: "BLANK" },
            },
          },
        ],
      },
    });
    expect(nodes[3]).toMatchObject({
      orderedListData: { indentation: 0 },
      nodes: [{ type: "LIST_ITEM", nodes: [{ type: "PARAGRAPH" }] }],
    });
    expect(nodes[5]).toMatchObject({
      imageData: {
        image: { src: { url: "https://cdn.example/cover.png" } },
        altText: "Cover",
      },
    });
    expect(renderArticleRicos(document, resolve)).toEqual({ nodes });
  });

  it("refuses inline code and unresolved or unsafe assets instead of dropping them", () => {
    expect(() =>
      renderArticleRicos({
        version: 1,
        blocks: [
          {
            type: "paragraph",
            children: [{ type: "text", text: "x", marks: ["code"] }],
          },
        ],
      })
    ).toThrow("Inline code");
    expect(() => renderArticleRicos(document)).toThrow(
      "Unresolved article asset"
    );
    expect(() =>
      renderArticleRicos(document, () => "javascript:alert(1)")
    ).toThrow();
  });

  it("compares visible text across HTML and Ricos regardless of markup normalization", () => {
    const html = renderArticleHtml(document, resolve);
    const ricos = renderArticleRicos(document, resolve);
    expect(comparableText(html)).toBe(comparableText(ricos));
    expect(comparableText(html)).toBe(
      "Hello<world>ReadthisQuotedOneconsta=1;Caption"
    );
    expect(comparableText("<P>Hello&nbsp;<b>&lt;world&gt;</b>&#33;</P>")).toBe(
      "Hello<world>!"
    );
    expect(comparableText("&#x110000;")).toBe("&#x110000;");
  });
});
