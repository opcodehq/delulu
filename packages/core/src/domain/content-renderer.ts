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

/** A Ricos (Wix rich content) node. Only the node types this document model produces are emitted. */
export interface RicosNode {
  readonly type: string;
  readonly id: string;
  readonly nodes: readonly RicosNode[];
  readonly [data: string]: unknown;
}

const ricosText = (child: Inline): RicosNode => {
  const decorations: unknown[] = [];
  if (child.type === "link") {
    decorations.push({
      type: "LINK",
      linkData: { link: { url: decodeUrl(child.href), target: "BLANK" } },
    });
  } else {
    for (const mark of new Set(child.marks ?? [])) {
      if (mark === "bold") {
        decorations.push({ type: "BOLD", fontWeightValue: 700 });
      } else if (mark === "italic") {
        decorations.push({ type: "ITALIC", italicData: true });
      } else {
        throw new Error("Inline code has no Ricos equivalent");
      }
    }
  }
  return {
    type: "TEXT",
    id: "",
    nodes: [],
    textData: { text: child.text, decorations },
  };
};

/**
 * Renders the article document as Ricos rich content. Inline code has no Ricos
 * decoration, so callers must reject it before rendering rather than drop it.
 */
export const renderArticleRicos = (
  document: ArticleDocument,
  resolveAsset?: (mediaId: string) => string | undefined
): { nodes: readonly RicosNode[] } => {
  let sequence = 0;
  const id = () => `n${(sequence++).toString(36)}`;
  const paragraph = (children: readonly Inline[]): RicosNode => ({
    type: "PARAGRAPH",
    id: id(),
    nodes: children.map(ricosText),
    paragraphData: {},
  });
  const nodes = decodeDocument(document, {
    onExcessProperty: "error",
  }).blocks.flatMap((block): RicosNode[] => {
    switch (block.type) {
      case "paragraph":
        return [paragraph(block.children)];
      case "heading":
        return [
          {
            type: "HEADING",
            id: id(),
            nodes: block.children.map(ricosText),
            headingData: { level: block.level },
          },
        ];
      case "quote":
        return [
          {
            type: "BLOCKQUOTE",
            id: id(),
            nodes: [paragraph(block.children)],
            blockquoteData: { indentation: 1 },
          },
        ];
      case "code":
        return [
          {
            type: "CODE_BLOCK",
            id: id(),
            nodes: [
              {
                type: "TEXT",
                id: "",
                nodes: [],
                textData: { text: block.text, decorations: [] },
              },
            ],
            codeBlockData: {},
          },
        ];
      case "list":
        return [
          {
            type: block.ordered ? "ORDERED_LIST" : "BULLETED_LIST",
            id: id(),
            nodes: block.items.map((item) => ({
              type: "LIST_ITEM",
              id: id(),
              nodes: [paragraph(item)],
            })),
            [block.ordered ? "orderedListData" : "bulletedListData"]: {
              indentation: 0,
            },
          },
        ];
      case "image": {
        const url = resolveAsset?.(block.media.id);
        if (!url) {
          throw new Error(`Unresolved article asset: ${block.media.id}`);
        }
        const image: RicosNode = {
          type: "IMAGE",
          id: id(),
          nodes: [],
          imageData: {
            containerData: {
              width: { size: "CONTENT" },
              alignment: "CENTER",
            },
            image: { src: { url: decodeUrl(url) } },
            altText: block.media.altText ?? "",
          },
        };
        return block.caption === undefined
          ? [image]
          : [
              image,
              paragraph([
                { type: "text", text: block.caption, marks: ["italic"] },
              ]),
            ];
      }
      default: {
        const unexpected: never = block;
        throw new Error(`Unsupported article block: ${String(unexpected)}`);
      }
    }
  });
  return { nodes };
};

const ricosTextOf = (node: unknown): string => {
  if (typeof node !== "object" || node === null) {
    return "";
  }
  const record = node as {
    textData?: { text?: unknown };
    nodes?: unknown;
  };
  const own =
    typeof record.textData?.text === "string" ? record.textData.text : "";
  const children = Array.isArray(record.nodes)
    ? record.nodes.map(ricosTextOf).join("")
    : "";
  return own + children;
};

const entities: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};
const tagPattern = /<[^>]*>/g;
const entityPattern = /&(#x[0-9a-f]+|#\d+|[a-z]+);/gi;
const whitespacePattern = /\s+/g;

/**
 * Text used to verify a remote article during reconciliation. Providers may
 * normalize markup and whitespace, so only the visible characters are compared.
 */
export const comparableText = (
  value: string | { readonly nodes?: unknown }
): string =>
  (typeof value === "string"
    ? value
        .replace(tagPattern, "")
        .replace(entityPattern, (match, entity: string) => {
          const lower = entity.toLowerCase();
          if (!lower.startsWith("#")) {
            return entities[lower] ?? match;
          }
          const code = lower.startsWith("#x")
            ? Number.parseInt(lower.slice(2), 16)
            : Number.parseInt(lower.slice(1), 10);
          return code <= 0x10_ff_ff ? String.fromCodePoint(code) : match;
        })
    : ricosTextOf(value)
  ).replace(whitespacePattern, "");
