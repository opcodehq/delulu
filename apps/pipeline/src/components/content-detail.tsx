import { Button } from "@delulu/design-system/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@delulu/design-system/components/ui/dropdown-menu";
import { Skeleton } from "@delulu/design-system/components/ui/skeleton";
import { Icon } from "@delulu/design-system/providers/icon";
import {
  Archive02Icon,
  ArrowExpandDiagonal01Icon,
  ArrowLeft01Icon,
  Cancel01Icon,
  MoreHorizontalIcon,
} from "@delulu/icons";
import { useMutation, useMutationState, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { Link } from "wouter";
import type {
  Content,
  ContentUpdate,
  WritingField,
} from "../../shared/content.ts";
import {
  CopyButton,
  useWritingMode,
  WritingArea,
  WritingTools,
} from "../editor/writing-area.tsx";
import { api, errorMessage } from "../lib/api.ts";
import { contentQuery, contentSaved } from "../lib/queries.ts";
import { scriptLength } from "../lib/time.ts";
import { useAutosaved } from "../lib/use-autosaved.ts";
import { ActivityList } from "./activity-list.tsx";
import { StageSelect } from "./choice-menu.tsx";
import { Deliveries } from "./deliveries.tsx";
import { Frame, Rails } from "./page.tsx";
import { Properties } from "./properties.tsx";
import { ConflictBanner, SaveState } from "./save-state.tsx";
import { SendDialog } from "./send-dialog.tsx";
import { LoadError } from "./states.tsx";
import { TitleInput } from "./title-input.tsx";

type Writing = Pick<Content, WritingField>;
const tabs = [
  { value: "script", label: "Script" },
  { value: "caption", label: "Post text" },
  { value: "history", label: "History" },
] as const;
type Tab = (typeof tabs)[number]["value"];

const Detail = ({
  content,
  onClose,
}: {
  content: Content;
  onClose?: () => void;
}) => {
  const path = `/content/${content.id}`;
  const { saver, value, status, error } = useAutosaved<Content, Writing>(
    "content",
    content,
    {
      save: (patch) => api.patch<Content>(path, patch),
      load: () => api.get<Content>(path),
      onSaved: contentSaved,
    }
  );
  const mutationKey = ["content", content.id];
  const update = useMutation({
    mutationKey,
    // One at a time, so an earlier answer never lands on a later one.
    scope: { id: path },
    mutationFn: (patch: ContentUpdate) => api.patch<Content>(path, patch),
    onSuccess: contentSaved,
    onError: (failure) => toast.error(errorMessage(failure)),
  });
  // Show every picked property at once while it saves. The next edit builds on
  // these, so a tag still on its way is not left out.
  const saving = useMutationState({
    filters: { mutationKey, status: "pending" },
    select: (mutation) => mutation.state.variables as Partial<Content>,
  });
  const shown: Content = Object.assign({}, content, ...saving);
  const [tab, setTab] = useState<Tab>("script");
  const [sending, setSending] = useState(false);
  const archived = content.archivedAt !== null;
  const { words, spoken } = scriptLength(value.script);
  const mode = useWritingMode(value.script);

  return (
    <article className="flex h-full flex-col">
      <header className="flex h-11 shrink-0 items-center gap-1 border-b px-1.5 max-md:h-14">
        {onClose ? (
          <Button
            aria-label="Close"
            onClick={onClose}
            size="icon"
            variant="ghost"
          >
            <Icon icon={Cancel01Icon} size={16} />
          </Button>
        ) : (
          <Button asChild size="icon" variant="ghost">
            <Link aria-label="Back to board" href="/">
              <Icon icon={ArrowLeft01Icon} size={16} />
            </Link>
          </Button>
        )}
        {onClose && (
          <Button asChild size="icon" variant="ghost">
            <Link aria-label="Open as full page" href={path}>
              <Icon icon={ArrowExpandDiagonal01Icon} size={16} />
            </Link>
          </Button>
        )}
        <StageSelect
          onChange={(stage) => update.mutate({ stage })}
          stage={shown.stage}
        />
        <span className="flex-1" />
        <SaveState error={error} status={status} />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button aria-label="More" size="icon" variant="ghost">
              <Icon icon={MoreHorizontalIcon} size={16} />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              onSelect={() => {
                update.mutate(
                  { archived: !archived },
                  {
                    onSuccess: () => {
                      if (archived) {
                        return;
                      }
                      onClose?.();
                      toast("Archived", {
                        action: {
                          label: "Undo",
                          onClick: () => update.mutate({ archived: false }),
                        },
                      });
                    },
                  }
                );
              }}
            >
              <Icon icon={Archive02Icon} size={16} />
              {archived ? "Restore" : "Archive"}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Button
          disabled={status === "conflict"}
          onClick={async () => {
            // The dialog starts from the saved copy.
            if (await saver.flush()) {
              setSending(true);
            } else {
              toast.error("Your latest text is not saved yet");
            }
          }}
        >
          Post
        </Button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <Rails>
          {status === "conflict" && <ConflictBanner saver={saver} />}
          {archived && (
            <p className="px-3 text-muted-foreground text-sm">
              Archived. It is hidden from the board.
            </p>
          )}
          <div className="px-[0.9375rem] pb-1">
            <TitleInput
              onChange={(title) => saver.edit({ title })}
              value={value.title}
            />
          </div>
          <Properties
            content={shown}
            onPositioning={(positioning) => saver.edit({ positioning })}
            positioning={value.positioning}
            update={update.mutate}
          />
          <Deliveries contentId={content.id} />
          <Frame
            footer={
              tab === "script" && words > 0
                ? `${words} words, about ${spoken} read aloud`
                : undefined
            }
            header={
              <>
                <div className="-ml-2 flex gap-0.5" role="tablist">
                  {tabs.map(({ value: name, label }) => (
                    <button
                      aria-selected={tab === name}
                      className="h-7 rounded-md px-2 text-[0.8125rem] text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-selected:bg-card aria-selected:font-medium aria-selected:text-foreground aria-selected:shadow-card"
                      key={name}
                      onClick={() => setTab(name)}
                      role="tab"
                      type="button"
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <span className="flex-1" />
                {tab === "script" && (
                  <WritingTools
                    label="Script"
                    mode={mode}
                    value={value.script}
                  />
                )}
                {tab === "caption" && (
                  <CopyButton label="Copy post text" text={value.caption} />
                )}
              </>
            }
          >
            {tab === "script" && (
              <div className="p-3">
                <WritingArea
                  label="Script"
                  mode={mode}
                  onChange={(script) => saver.edit({ script })}
                  placeholder="Write the script, or type / for headings, lists and tables"
                  value={value.script}
                />
              </div>
            )}
            {tab === "caption" && (
              <textarea
                aria-label="Post text"
                className="auto-grow block min-h-[40vh] w-full rounded-[inherit] bg-transparent p-3 text-[0.9375rem] leading-relaxed outline-none max-md:text-base"
                maxLength={65_000}
                onChange={(event) =>
                  saver.edit({ caption: event.target.value })
                }
                placeholder="The exact text that goes out with the post"
                value={value.caption}
              />
            )}
            {tab === "history" && <ActivityList subjectId={content.id} />}
          </Frame>
        </Rails>
      </div>
      <SendDialog
        content={{ ...content, ...value }}
        onOpenChange={setSending}
        open={sending}
      />
    </article>
  );
};

export const ContentDetail = ({
  id,
  onClose,
}: {
  id: string;
  onClose?: () => void;
}) => {
  const query = useQuery(contentQuery(id));
  if (query.data) {
    return <Detail content={query.data} key={id} onClose={onClose} />;
  }
  if (query.isError) {
    return (
      <div className="flex h-full flex-col">
        <div className="p-3">
          {onClose ? (
            <Button onClick={onClose} variant="ghost">
              Close
            </Button>
          ) : (
            <Button asChild variant="ghost">
              <Link href="/">Back to board</Link>
            </Button>
          )}
        </div>
        <LoadError error={query.error} retry={() => query.refetch()} />
      </div>
    );
  }
  return (
    <div className="mx-auto w-full max-w-2xl space-y-4 px-8 py-24">
      <Skeleton className="h-8 w-3/5" />
      <Skeleton className="h-4 w-2/5" />
      <Skeleton className="h-4 w-1/3" />
    </div>
  );
};
