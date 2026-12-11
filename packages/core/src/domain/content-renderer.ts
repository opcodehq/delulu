import { Schema } from "effect";
import { ArticleDocument, ContentUrl } from "./content";

export const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (character) => {
    switch (character) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });

const decodeUrl = Schema.decodeUnknownSync(ContentUrl);
const decodeDocument = Schema.decodeUnknownSync(ArticleDocument);
type Inline = Extract<
  ArticleDocument["blocks"][number],
  { type: "paragraph" }
>["children"][number];

const renderInline = (children: readonly Inline[]): string =>
  children
    .map((child) => {
      let text = escapeHtml(child.text);
      if (child.type === "link") {
        return `<a href="${escapeHtml(decodeUrl(child.href))}">${text}</a>`;
      }
      for (const mark of new Set(child.marks ?? [])) {
        switch (mark) {
          case "bold":
            text = `<strong>${text}</strong>`;
            break;
          case "italic":
            text = `<em>${text}</em>`;
            break;
          case "code":
            text = `<code>${text}</code>`;
            break;
          default:
            break;
        }
      }
      return text;
    })
    .join("");

export const renderArticleHtml = (
  document: ArticleDocument,
  resolveAsset?: (mediaId: string) => string | undefined
): string =>
  decodeDocument(document, { onExcessProperty: "error" })
    .blocks.map((block) => {
      switch (block.type) {
        case "paragraph":
          return `<p>${renderInline(block.children)}</p>`;
        case "heading":
          return `<h${block.level}>${renderInline(block.children)}</h${block.level}>`;
        case "quote":
          return `<blockquote>${renderInline(block.children)}</blockquote>`;
        case "code":
          return `<pre><code>${escapeHtml(block.text)}</code></pre>`;
        case "list": {
          const tag = block.ordered ? "ol" : "ul";
          return `<${tag}>${block.items.map((item) => `<li>${renderInline(item)}</li>`).join("")}</${tag}>`;
        }
        case "image": {
          const url = resolveAsset?.(block.media.id);
          if (!url) {
            throw new Error(`Unresolved article asset: ${block.media.id}`);
          }
          const caption =
            block.caption === undefined
              ? ""
              : `<figcaption>${escapeHtml(block.caption)}</figcaption>`;
          return `<figure><img src="${escapeHtml(decodeUrl(url))}" alt="${escapeHtml(block.media.altText ?? "")}">${caption}</figure>`;
        }
        default: {
          const unexpected: never = block;
          throw new Error(`Unsupported article block: ${String(unexpected)}`);
        }
      }
    })
    .join("\n");
