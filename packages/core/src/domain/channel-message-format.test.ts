import { describe, expect, it } from "vitest";
import {
  formatChannelText,
  parseChannelMarkdown,
} from "./channel-message-format";
import { decodeContentPayload } from "./content";

describe("channel message markdown", () => {
  it("produces plain text and explicit spans instead of provider markup", () => {
    expect(
      parseChannelMarkdown(
        "**Launch** is _live_, see [the notes](https://example.com/n?a=1&b=2)"
      )
    ).toEqual({
      text: "Launch is live, see the notes",
      spans: [
        { type: "bold", offset: 0, length: 6 },
        { type: "italic", offset: 10, length: 4 },
        {
          type: "link",
          offset: 20,
          length: 9,
          url: "https://example.com/n?a=1&b=2",
        },
      ],
    });
  });

  it("nests emphasis and keeps code literal", () => {
    expect(parseChannelMarkdown("**bold *both* ~~gone~~** `a*b*c`")).toEqual({
      text: "bold both gone a*b*c",
      spans: [
        { type: "bold", offset: 0, length: 14 },
        { type: "italic", offset: 5, length: 4 },
        { type: "strikethrough", offset: 10, length: 4 },
        { type: "code", offset: 15, length: 5 },
      ],
    });
  });

  it("parses fenced blocks with an optional language", () => {
    expect(parseChannelMarkdown("Run:\n```sh\nnpm i\n```")).toEqual({
      text: "Run:\nnpm i",
      spans: [{ type: "pre", offset: 5, length: 5, language: "sh" }],
    });
  });

  it("leaves unmatched, intraword and escaped delimiters literal", () => {
    expect(
      parseChannelMarkdown("snake_case_name 2 * 3 \\*not\\* **open")
    ).toEqual({ text: "snake_case_name 2 * 3 *not* **open", spans: [] });
  });

  it("rejects unsafe or relative link targets as text", () => {
    expect(
      parseChannelMarkdown("[x](javascript:alert(1)) [y](/relative)").spans
    ).toEqual([]);
  });

  it("counts offsets in UTF-16 code units", () => {
    const parsed = parseChannelMarkdown("😀 **hi**");
    expect(parsed.text).toBe("😀 hi");
    expect(parsed.spans).toEqual([{ type: "bold", offset: 3, length: 2 }]);
  });

  it("never interprets plain text", () => {
    expect(formatChannelText("**not bold**", "plain_text")).toEqual({
      text: "**not bold**",
      spans: [],
    });
  });

  it("accepts an optional reply reference in the content contract", () => {
    expect(
      decodeContentPayload({
        kind: "channel_message",
        schemaVersion: 1,
        content: {
          text: "Reply",
          format: "markdown",
          media: [],
          replyToMessageId: "message-1",
        },
      }).kind
    ).toBe("channel_message");
  });
});

it("preserves maximum-size unmatched labels and emphasis and handles escaped nested labels", () => {
  for (const text of [
    "[".repeat(40_000),
    " *a ".repeat(10_000),
    " _a ".repeat(10_000),
  ]) {
    expect(parseChannelMarkdown(text)).toEqual({ text, spans: [] });
  }
  expect(parseChannelMarkdown("[[one] two\\]](https://example.com)")).toEqual({
    text: "[one] two]",
    spans: [
      { type: "link", url: "https://example.com", offset: 0, length: 10 },
    ],
  });
});
