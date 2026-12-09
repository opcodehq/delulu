import type {
  ArticleContent,
  ArticleDocument,
} from "@delulu/core/domain/content";
import { createElement, type ReactNode } from "react";

type Inline = Extract<
  ArticleDocument["blocks"][number],
  { type: "paragraph" }
>["children"][number];
const inline = (values: readonly Inline[]): ReactNode =>
  values.map((value, position) => {
    if (value.type === "link") {
      return (
        <a
          className="underline"
          href={value.href}
          key={`inline-${position}`}
          rel="noreferrer"
        >
          {value.text}
        </a>
      );
    }
    let child: ReactNode = value.text;
    for (const mark of value.marks ?? []) {
      child = createElement(
        mark === "bold" ? "strong" : mark === "italic" ? "em" : "code",
        null,
        child
      );
    }
    return <span key={`inline-${position}`}>{child}</span>;
  });

export function ArticlePreview({
  content,
  images,
}: {
  content: typeof ArticleContent.Type;
  images: readonly { id: string; url: string }[];
}) {
  return (
    <article aria-label="Article preview" className="space-y-4 break-words">
      <h2 className="font-semibold text-xl">{content.title}</h2>
      {content.summary && (
        <p className="text-muted-foreground">{content.summary}</p>
      )}
      {content.document.blocks.map((block, position) => {
        const key = `block-${position}`;
        switch (block.type) {
          case "paragraph":
            return <p key={key}>{inline(block.children)}</p>;
          case "heading":
            return createElement(
              `h${block.level}`,
              { key, className: "font-semibold text-lg" },
              inline(block.children)
            );
          case "quote":
            return (
              <blockquote className="border-l-2 pl-4" key={key}>
                {inline(block.children)}
              </blockquote>
            );
          case "code":
            return (
              <pre
                className="overflow-x-auto rounded-md bg-muted p-3"
                key={key}
              >
                <code>{block.text}</code>
              </pre>
            );
          case "list":
            return createElement(
              block.ordered ? "ol" : "ul",
              {
                key,
                className: block.ordered
                  ? "list-decimal pl-6"
                  : "list-disc pl-6",
              },
              block.items.map((item, index) => (
                <li key={`item-${index}`}>{inline(item)}</li>
              ))
            );
          case "image": {
            const source = images.find((image) => image.id === block.media.id);
            return (
              <figure key={key}>
                {source ? (
                  <img
                    alt={block.media.altText ?? ""}
                    className="max-w-full"
                    src={source.url}
                  />
                ) : (
                  <p>{block.media.altText || "Image unavailable"}</p>
                )}
                {block.caption && (
                  <figcaption className="text-muted-foreground text-sm">
                    {block.caption}
                  </figcaption>
                )}
              </figure>
            );
          }
          default:
            return null;
        }
      })}
    </article>
  );
}
