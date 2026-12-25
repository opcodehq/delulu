import { Button } from "@delulu/design-system/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@delulu/design-system/components/ui/dialog";
import { useMutation } from "@tanstack/react-query";
import { type FormEvent, useEffect, useState } from "react";
import { toast } from "sonner";
import {
  type Content,
  type ContentCreate,
  type Format,
  formatLabels,
  type Platform,
  type Stage,
} from "../../shared/content.ts";
import { api, errorMessage } from "../lib/api.ts";
import { contentSaved } from "../lib/queries.ts";
import { useReturnFocus } from "../lib/use-return-focus.ts";
import {
  ChoiceMenu,
  formatChoices,
  PlatformMenu,
  StageSelect,
} from "./choice-menu.tsx";
import { PlatformIcons } from "./marks.tsx";
import { Panel } from "./page.tsx";

export const useCreateContent = () =>
  useMutation({
    mutationFn: (input: ContentCreate) => api.post<Content>("/content", input),
    onSuccess: contentSaved,
    onError: (error) => toast.error(errorMessage(error)),
  });

const LAST_FORMAT = "pipeline:last-format";
const lastFormat = () => {
  const saved = localStorage.getItem(LAST_FORMAT);
  return saved && saved in formatLabels ? (saved as Format) : "reel";
};

export const NewContent = ({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (content: Content) => void;
}) => {
  const [title, setTitle] = useState("");
  const [script, setScript] = useState("");
  const [stage, setStage] = useState<Stage>("idea");
  const [format, setFormat] = useState<Format>(lastFormat);
  const [platforms, setPlatforms] = useState<Platform[]>([]);
  const create = useCreateContent();
  const returnFocus = useReturnFocus(open);

  useEffect(() => {
    if (open) {
      setFormat(lastFormat());
    }
  }, [open]);

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!title.trim() || create.isPending) {
      return;
    }
    const content = await create
      .mutateAsync({ title, script, stage, format, platforms })
      .catch(() => null);
    if (!content) {
      return;
    }
    localStorage.setItem(LAST_FORMAT, format);
    setTitle("");
    setScript("");
    setStage("idea");
    setPlatforms([]);
    onOpenChange(false);
    onCreated(content);
  };

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="sm:max-w-xl" onCloseAutoFocus={returnFocus}>
        <DialogHeader className="sr-only">
          <DialogTitle>New content</DialogTitle>
          <DialogDescription>
            Add a title and, if you have one, a script.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit}>
          <Panel className="flex flex-col gap-2 p-4">
            <input
              aria-label="Title"
              autoFocus
              className="w-full bg-transparent pr-8 font-semibold text-lg outline-none"
              maxLength={300}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="What are you making?"
              value={title}
            />
            <textarea
              aria-label="Script"
              className="auto-grow max-h-[45vh] min-h-32 w-full bg-transparent text-sm leading-relaxed outline-none max-md:text-base"
              onChange={(event) => setScript(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                  submit();
                }
              }}
              placeholder="Paste a script or start writing. Markdown works."
              value={script}
            />
          </Panel>
          <div className="flex flex-wrap items-center gap-1 px-2 pt-2 pb-1">
            <StageSelect onChange={setStage} stage={stage} />
            <ChoiceMenu
              choices={formatChoices}
              label="Format"
              onChange={setFormat}
              value={format}
            >
              {formatLabels[format]}
            </ChoiceMenu>
            <PlatformMenu
              label="Platforms"
              onChange={setPlatforms}
              value={platforms}
            >
              {platforms.length ? (
                <PlatformIcons platforms={platforms} />
              ) : (
                <span className="text-muted-foreground">Platforms</span>
              )}
            </PlatformMenu>
            <Button
              className="ml-auto"
              disabled={!title.trim() || create.isPending}
              type="submit"
            >
              Create
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
};
