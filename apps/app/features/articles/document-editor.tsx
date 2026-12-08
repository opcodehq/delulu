"use client";

import type { ArticleDocument } from "@delulu/core/domain/content";
import { Button } from "@delulu/design-system/components/ui/button";
import { Input } from "@delulu/design-system/components/ui/input";
import { Textarea } from "@delulu/design-system/components/ui/textarea";
import { useId, useState } from "react";

type Block = ArticleDocument["blocks"][number];
type Inline = Extract<Block, { type: "paragraph" }>["children"][number];
const text = (): Inline => ({ type: "text", text: "" });
const fieldClass = "min-h-11 rounded-md border bg-background px-3 text-sm";

function InlineEditor({
  value,
  onChange,
}: {
  value: readonly Inline[];
  onChange: (value: readonly Inline[]) => void;
}) {
  const prefix = useId();
  return (
    <div className="space-y-3">
      {value.map((inline, index) => (
        <div className="space-y-2" key={`${prefix}-${index}`}>
          <label
            className="block space-y-1"
            htmlFor={`${prefix}-text-${index}`}
          >
            <span className="text-sm">Text {index + 1}</span>
            <Textarea
              id={`${prefix}-text-${index}`}
              onChange={(event) =>
                onChange(
                  value.map((item, position) =>
                    position === index
                      ? { ...item, text: event.target.value }
                      : item
                  )
                )
              }
              value={inline.text}
            />
          </label>
          {inline.type === "link" ? (
            <label
              className="block space-y-1"
              htmlFor={`${prefix}-link-${index}`}
            >
              <span className="text-sm">Link URL</span>
              <Input
                id={`${prefix}-link-${index}`}
                onChange={(event) =>
                  onChange(
                    value.map((item, position) =>
                      position === index
                        ? { ...inline, href: event.target.value }
                        : item
                    )
                  )
                }
                type="url"
                value={inline.href}
              />
            </label>
          ) : (
            <div className="flex flex-wrap gap-3">
              {(["bold", "italic", "code"] as const).map((mark) => (
                <label
                  className="flex min-h-11 items-center gap-2 text-sm"
                  key={mark}
                >
                  <input
                    checked={inline.marks?.includes(mark) ?? false}
                    onChange={(event) =>
                      onChange(
                        value.map((item, position) =>
                          position === index
                            ? {
                                ...inline,
                                marks: event.target.checked
                                  ? [...(inline.marks ?? []), mark]
                                  : (inline.marks ?? []).filter(
                                      (current) => current !== mark
                                    ),
                              }
                            : item
                        )
                      )
                    }
                    type="checkbox"
                  />
                  {mark}
                </label>
              ))}
            </div>
          )}
        </div>
      ))}
      <div className="flex flex-wrap gap-2">
        <Button
          className="min-h-11"
          onClick={() => onChange([...value, text()])}
          type="button"
          variant="outline"
        >
          Add text
        </Button>
        <Button
          className="min-h-11"
          onClick={() =>
            onChange([...value, { type: "link", text: "", href: "https://" }])
          }
          type="button"
          variant="outline"
        >
          Add link
        </Button>
      </div>
    </div>
  );
}

function BlockEditor({
  block,
  onChange,
  images,
}: {
  block: Block;
  onChange: (value: Block) => void;
  images: readonly { id: string; url: string }[];
}) {
  const prefix = useId();
  if (block.type === "code") {
    return (
      <label className="block space-y-1" htmlFor={`${prefix}-code`}>
        <span className="text-sm">Code</span>
        <Textarea
          className="font-mono"
          id={`${prefix}-code`}
          onChange={(event) => onChange({ ...block, text: event.target.value })}
          value={block.text}
        />
      </label>
    );
  }
  if (block.type === "list") {
    return (
      <div className="space-y-3">
        <label className="flex min-h-11 items-center gap-2">
          <input
            checked={block.ordered}
            onChange={(event) =>
              onChange({ ...block, ordered: event.target.checked })
            }
            type="checkbox"
          />
          Numbered list
        </label>
        {block.items.map((item, index) => (
          <fieldset
            className="rounded-md border p-3"
            key={`${prefix}-${index}`}
          >
            <legend className="px-1 text-sm">Item {index + 1}</legend>
            <InlineEditor
              onChange={(value) =>
                onChange({
                  ...block,
                  items: block.items.map((current, position) =>
                    position === index ? value : current
                  ),
                })
              }
              value={item}
            />
          </fieldset>
        ))}
        <Button
          className="min-h-11"
          onClick={() =>
            onChange({ ...block, items: [...block.items, [text()]] })
          }
          type="button"
          variant="outline"
        >
          Add list item
        </Button>
      </div>
    );
  }
  if (block.type === "image") {
    return (
      <div className="space-y-3">
        <label className="block space-y-1">
          <span className="text-sm">Library image</span>
          <select
            className={`${fieldClass} w-full`}
            onChange={(event) =>
              onChange({
                ...block,
                media: {
                  ...block.media,
                  id: event.target.value as typeof block.media.id,
                },
              })
            }
            value={block.media.id}
          >
            {images.map((image) => (
              <option key={image.id} value={image.id}>
                {new URL(image.url).pathname.split("/").at(-1)}
              </option>
            ))}
          </select>
        </label>
        <label className="block space-y-1" htmlFor={`${prefix}-alt`}>
          <span className="text-sm">Image description</span>
          <Input
            id={`${prefix}-alt`}
            onChange={(event) =>
              onChange({
                ...block,
                media: { ...block.media, altText: event.target.value },
              })
            }
            value={block.media.altText ?? ""}
          />
        </label>
        <label className="block space-y-1" htmlFor={`${prefix}-caption`}>
          <span className="text-sm">Caption</span>
          <Input
            id={`${prefix}-caption`}
            onChange={(event) =>
              onChange({ ...block, caption: event.target.value })
            }
            value={block.caption ?? ""}
          />
        </label>
      </div>
    );
  }
  return (
    <div className="space-y-3">
      {block.type === "heading" && (
        <label className="block space-y-1">
          <span className="text-sm">Heading level</span>
          <select
            className={fieldClass}
            onChange={(event) =>
              onChange({ ...block, level: Number(event.target.value) })
            }
            value={block.level}
          >
            {[1, 2, 3, 4, 5, 6].map((level) => (
              <option key={level} value={level}>
                {level}
              </option>
            ))}
          </select>
        </label>
      )}
      <InlineEditor
        onChange={(children) => onChange({ ...block, children })}
        value={block.children}
      />
    </div>
  );
}

export function DocumentEditor({
  document,
  onChange,
  images,
}: {
  document: ArticleDocument;
  onChange: (document: ArticleDocument) => void;
  images: readonly { id: string; url: string }[];
}) {
  const [ids, setIds] = useState(() =>
    document.blocks.map(() => crypto.randomUUID())
  );
  const [kind, setKind] = useState<Block["type"]>("paragraph");
  const add = () => {
    const block: Block =
      kind === "code"
        ? { type: "code", text: "" }
        : kind === "heading"
          ? { type: "heading", level: 2, children: [text()] }
          : kind === "list"
            ? { type: "list", ordered: false, items: [[text()]] }
            : kind === "image"
              ? {
                  type: "image",
                  media: {
                    id: images[0]!.id as Extract<
                      Block,
                      { type: "image" }
                    >["media"]["id"],
                  },
                }
              : { type: kind, children: [text()] };
    setIds([...ids, crypto.randomUUID()]);
    onChange({ ...document, blocks: [...document.blocks, block] });
  };
  return (
    <section aria-label="Article body" className="space-y-4">
      {document.blocks.map((block, index) => (
        <fieldset className="space-y-3 rounded-md border p-4" key={ids[index]}>
          <legend className="px-1 font-medium text-sm">
            {block.type} {index + 1}
          </legend>
          <BlockEditor
            block={block}
            images={images}
            onChange={(value) =>
              onChange({
                ...document,
                blocks: document.blocks.map((item, position) =>
                  position === index ? value : item
                ),
              })
            }
          />
          <Button
            className="min-h-11"
            onClick={() => {
              setIds(ids.filter((_, position) => position !== index));
              onChange({
                ...document,
                blocks: document.blocks.filter(
                  (_, position) => position !== index
                ),
              });
            }}
            type="button"
            variant="outline"
          >
            Remove block {index + 1}
          </Button>
        </fieldset>
      ))}
      <div className="flex flex-wrap items-center gap-2">
        <label className="sr-only" htmlFor="article-block-type">
          New block type
        </label>
        <select
          className={fieldClass}
          id="article-block-type"
          onChange={(event) => setKind(event.target.value as Block["type"])}
          value={kind}
        >
          {(
            ["paragraph", "heading", "quote", "list", "code", "image"] as const
          ).map((type) => (
            <option
              disabled={type === "image" && images.length === 0}
              key={type}
              value={type}
            >
              {type}
            </option>
          ))}
        </select>
        <Button
          className="min-h-11"
          disabled={kind === "image" && images.length === 0}
          onClick={add}
          type="button"
          variant="outline"
        >
          Add block
        </Button>
      </div>
    </section>
  );
}
