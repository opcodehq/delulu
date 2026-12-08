import { describe, expect, it } from "vitest";
import { MediaId, makeId } from "../kernel/ids";
import { decodeContentPayload } from "./content";
import { renderArticleHtml } from "./content-renderer";

const article = {
  kind: "article",
  schemaVersion: 1,
  content: {
    title: "A launch",
    document: {
      version: 1,
      blocks: [
        {
          type: "heading",
          level: 2,
          children: [{ type: "text", text: "Hello <world>" }],
        },
        {
          type: "paragraph",
          children: [
            {
              type: "link",
              text: 'Visit "us"',
              href: "https://example.com/?a=1&b=2",
            },
          ],
        },
      ],
    },
  },
} as const;

describe("versioned authored content", () => {
  it("keeps articles independent from social segments and round trips the document", () => {
    expect(decodeContentPayload(JSON.parse(JSON.stringify(article)))).toEqual(
      article
    );
  });

  it("rejects advertising state mixed into an authored article", () => {
    expect(() =>
      decodeContentPayload({
        ...article,
        content: { ...article.content, budget: 100 },
      })
    ).toThrow();
  });

  it.each([
    "javascript:alert(1)",
    "data:text/html,<script>",
    "//evil.example",
    "https://user:secret@example.com",
  ])("rejects unsafe document links: %s", (href) => {
    expect(() =>
      decodeContentPayload({
        ...article,
        content: {
          ...article.content,
          document: {
            version: 1,
            blocks: [
              {
                type: "paragraph",
                children: [{ type: "link", text: "link", href }],
              },
            ],
          },
        },
      })
    ).toThrow();
  });

  it("rejects unknown schema versions and invalid heading levels", () => {
    expect(() =>
      decodeContentPayload({ ...article, schemaVersion: 2 })
    ).toThrow();
    expect(() =>
      decodeContentPayload({
        ...article,
        content: {
          ...article.content,
          document: {
            version: 1,
            blocks: [{ type: "heading", level: 9, children: [] }],
          },
        },
      })
    ).toThrow();
  });

  it("renders authored strings as escaped HTML with safe attributes", () => {
    const parsed = decodeContentPayload(article);
    if (parsed.kind !== "article") {
      throw new Error("Expected article");
    }
    expect(renderArticleHtml(parsed.content.document)).toBe(
      '<h2>Hello &lt;world&gt;</h2>\n<p><a href="https://example.com/?a=1&amp;b=2">Visit &quot;us&quot;</a></p>'
    );
    expect(() =>
      renderArticleHtml({
        version: 1,
        blocks: [
          {
            type: "heading",
            level: "2><script>alert(1)</script>" as unknown as number,
            children: [],
          },
        ],
      })
    ).toThrow();
  });

  it("requires explicit resolved assets and preserves contextual alt text", () => {
    const id = makeId(MediaId);
    const document = {
      version: 1 as const,
      blocks: [{ type: "image" as const, media: { id, altText: 'A "cover"' } }],
    };
    expect(() => renderArticleHtml(document)).toThrow(
      "Unresolved article asset"
    );
    expect(
      renderArticleHtml(document, () => "https://cdn.example/cover.png")
    ).toBe(
      '<figure><img src="https://cdn.example/cover.png" alt="A &quot;cover&quot;"></figure>'
    );
    expect(() =>
      renderArticleHtml(document, () => "javascript:alert(1)")
    ).toThrow();
  });

  it("gives channel messages their own formatting contract", () => {
    expect(
      decodeContentPayload({
        kind: "channel_message",
        schemaVersion: 1,
        content: { text: "Hi", format: "plain_text", media: [] },
      }).kind
    ).toBe("channel_message");
    expect(() =>
      decodeContentPayload({
        kind: "channel_message",
        schemaVersion: 1,
        content: { title: "Article", groups: [] },
      })
    ).toThrow();
  });
});
