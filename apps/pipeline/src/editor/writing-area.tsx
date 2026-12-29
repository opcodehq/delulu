import { Button } from "@delulu/design-system/components/ui/button";
import { Skeleton } from "@delulu/design-system/components/ui/skeleton";
import { cn } from "@delulu/design-system/lib/utils";
import { Icon } from "@delulu/design-system/providers/icon";
import { Copy01Icon, SourceCodeIcon, Tick02Icon } from "@delulu/icons";
import { lazy, Suspense, useState } from "react";
import { toast } from "sonner";
import { fitsVisualEditor } from "./fits.ts";

const MarkdownEditor = lazy(() => import("./markdown-editor.tsx"));

export const CopyButton = ({
  text,
  label,
  children,
}: {
  text: string;
  label: string;
  /** Words beside the icon, for places where it would not explain itself. */
  children?: string;
}) => {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      aria-label={label}
      disabled={!text}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        } catch {
          toast.error("Your browser blocked copying");
        }
      }}
      size={children ? "default" : "icon"}
      title={copied ? "Copied" : "Copy"}
      variant="ghost"
    >
      <Icon icon={copied ? Tick02Icon : Copy01Icon} size={16} />
      {children}
    </Button>
  );
};

/** Visual writing by default, with the Markdown source one click away. */
export const useWritingMode = (value: string) => {
  const [source, setSource] = useState(() => !fitsVisualEditor(value));
  const [refused, setRefused] = useState<string | null>(null);
  const fits = fitsVisualEditor(value) && value !== refused;
  return {
    fits,
    // Text that arrives later, from an agent for example, gets the same check.
    showSource: source || !fits,
    toggle: () => setSource(!source),
    /** The editor opened this text and could not hold all of it. */
    refuse: (text: string) => {
      setRefused(text);
      setSource(true);
    },
  };
};
type WritingMode = ReturnType<typeof useWritingMode>;

export const WritingTools = ({
  label,
  value,
  mode: { fits, showSource, toggle },
}: {
  label: string;
  value: string;
  mode: WritingMode;
}) => (
  <div className="flex items-center text-muted-foreground">
    <Button
      aria-label="Markdown"
      aria-pressed={showSource}
      className={cn(showSource && "bg-accent text-foreground")}
      disabled={!fits}
      onClick={toggle}
      size="icon"
      title={
        fits
          ? "Edit as Markdown"
          : "The visual editor would lose part of this text, such as HTML, footnotes or a linked image"
      }
      variant="ghost"
    >
      <Icon icon={SourceCodeIcon} size={16} />
    </Button>
    <CopyButton label={`Copy ${label.toLowerCase()}`} text={value} />
  </div>
);

export const WritingArea = ({
  label,
  value,
  onChange,
  placeholder,
  mode,
}: {
  label: string;
  value: string;
  onChange: (markdown: string) => void;
  placeholder: string;
  mode: WritingMode;
}) =>
  mode.showSource ? (
    <textarea
      aria-label={`${label} Markdown`}
      className="auto-grow block min-h-[45vh] w-full bg-transparent font-mono text-[0.875rem] leading-relaxed outline-none max-md:text-base"
      onChange={(event) => onChange(event.target.value)}
      placeholder={placeholder}
      spellCheck={false}
      value={value}
    />
  ) : (
    <Suspense
      fallback={
        <div className="space-y-3">
          <Skeleton className="h-4 w-4/5" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-3/5" />
        </div>
      }
    >
      <MarkdownEditor
        label={label}
        onChange={onChange}
        onRefuse={mode.refuse}
        placeholder={placeholder}
        value={value}
      />
    </Suspense>
  );
