import { Button } from "@delulu/design-system/components/ui/button";
import { cn } from "@delulu/design-system/lib/utils";
import { Icon } from "@delulu/design-system/providers/icon";
import { ArrowUpRight01Icon, Cancel01Icon } from "@delulu/icons";
import { useState } from "react";
import { toast } from "sonner";
import {
  type Content,
  type ContentLink,
  type ContentUpdate,
  formatLabels,
  webLink,
} from "../../shared/content.ts";
import { ChoiceMenu, formatChoices, PlatformMenu } from "./choice-menu.tsx";
import { PlatformIcons } from "./marks.tsx";
import { Frame } from "./page.tsx";

const WWW = /^www\./;
const HASH = /^#/;

const chipStyle =
  "flex h-[var(--control-height,2rem)] items-center gap-1.5 rounded-md bg-card px-2.5 font-normal text-[0.8125rem] shadow-card hover:bg-card";
const inputStyle =
  "order-1 h-[var(--control-height,2rem)] w-auto rounded-md bg-transparent px-2 text-[0.8125rem] outline-none [field-sizing:content] placeholder:text-muted-foreground hover:bg-accent focus:min-w-32 focus:bg-accent max-md:text-base";

const Tags = ({
  tags,
  onChange,
}: {
  tags: readonly string[];
  onChange: (tags: string[]) => void;
}) => {
  const [text, setText] = useState("");
  const add = () => {
    const added = text
      .split(",")
      .map((tag) => tag.trim().replace(HASH, "").toLowerCase())
      .filter((tag) => tag && !tags.includes(tag));
    setText("");
    if (added.length) {
      onChange([...tags, ...added]);
    }
  };
  return (
    <>
      {tags.map((tag) => (
        <Button
          aria-label={`Remove tag ${tag}`}
          className={cn(chipStyle, "text-foreground")}
          key={tag}
          onClick={() => onChange(tags.filter((item) => item !== tag))}
          variant="ghost"
        >
          {tag}
          <Icon icon={Cancel01Icon} size={12} />
        </Button>
      ))}
      <input
        aria-label="Add a tag"
        className={inputStyle}
        maxLength={40}
        onBlur={add}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            add();
          }
        }}
        placeholder="Add tag"
        value={text}
      />
    </>
  );
};

const linkName = ({ label, url }: ContentLink) =>
  label || new URL(url).host.replace(WWW, "");

const Links = ({
  links,
  onChange,
}: {
  links: readonly ContentLink[];
  onChange: (links: ContentLink[]) => void;
}) => {
  const [text, setText] = useState("");
  const add = () => {
    const url = text.trim();
    if (!url) {
      return;
    }
    if (!(URL.canParse(url) && webLink.test(url))) {
      toast.error("Paste a full link, starting with https://");
      return;
    }
    setText("");
    onChange([...links, { url }]);
  };
  return (
    <>
      {links.map((link, index) => (
        <span
          className="flex items-center rounded-md bg-card shadow-card"
          key={`${link.url}-${index}`}
        >
          <a
            className="flex h-[var(--control-height,2.25rem)] items-center gap-1 pl-2.5 text-[0.8125rem] underline-offset-4 hover:underline"
            href={link.url}
            rel="noreferrer"
            target="_blank"
            title={link.url}
          >
            {linkName(link)}
            <Icon icon={ArrowUpRight01Icon} size={14} />
          </a>
          <Button
            aria-label={`Remove link to ${linkName(link)}`}
            onClick={() => onChange(links.filter((_, item) => item !== index))}
            size="icon-sm"
            variant="ghost"
          >
            <Icon icon={Cancel01Icon} size={12} />
          </Button>
        </span>
      ))}
      <input
        aria-label="Add a link"
        className={inputStyle}
        onBlur={add}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            add();
          }
        }}
        placeholder="Add link"
        value={text}
      />
    </>
  );
};

export const Properties = ({
  content,
  update,
  positioning,
  onPositioning,
}: {
  content: Content;
  update: (patch: ContentUpdate) => void;
  positioning: string;
  onPositioning: (text: string) => void;
}) => (
  <Frame
    footer={
      <div className="-mx-2 flex flex-wrap items-center gap-1.5 text-foreground">
        <ChoiceMenu
          choices={formatChoices}
          className={chipStyle}
          label="Format"
          onChange={(format) => update({ format })}
          value={content.format}
        >
          {formatLabels[content.format]}
        </ChoiceMenu>
        <PlatformMenu
          className={content.platforms.length ? chipStyle : undefined}
          label="Platforms"
          onChange={(platforms) => update({ platforms })}
          value={content.platforms}
        >
          {content.platforms.length ? (
            <PlatformIcons platforms={content.platforms} />
          ) : (
            <span className="text-[0.8125rem] text-muted-foreground">
              Add platforms
            </span>
          )}
        </PlatformMenu>
        <Tags onChange={(tags) => update({ tags })} tags={content.tags} />
        <Links links={content.links} onChange={(links) => update({ links })} />
      </div>
    }
    header={<h2 className="font-medium">Positioning</h2>}
  >
    <textarea
      aria-label="Positioning"
      className="auto-grow block w-full rounded-[inherit] bg-transparent px-3 py-2 text-sm leading-relaxed outline-none placeholder:text-muted-foreground max-md:text-base"
      maxLength={4000}
      onChange={(event) => onPositioning(event.target.value)}
      placeholder="Who is this for, and why will they stop scrolling?"
      rows={1}
      value={positioning}
    />
  </Frame>
);
