import { Button } from "@delulu/design-system/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@delulu/design-system/components/ui/dialog";
import { Skeleton } from "@delulu/design-system/components/ui/skeleton";
import { cn } from "@delulu/design-system/lib/utils";
import { Icon } from "@delulu/design-system/providers/icon";
import { ArrowDown01Icon, PlayIcon } from "@delulu/icons";
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import type { Content, Platform } from "../../shared/content.ts";
import {
  type Delivery,
  type DeluluAccount,
  type DeluluMedia,
  type SendRequest,
  type TikTokAudience,
  tikTokAudiences,
} from "../../shared/delulu.ts";
import { ApiError, api, errorMessage } from "../lib/api.ts";
import { deluluUrl } from "../lib/config.ts";
import { accountsQuery, mediaQuery } from "../lib/queries.ts";
import { attemptId, endAttempt, startAttempt } from "../lib/send-attempt.ts";
import { useReturnFocus } from "../lib/use-return-focus.ts";
import { ChoiceMenu, rowTriggerStyle } from "./choice-menu.tsx";
import { refreshDeliveries } from "./deliveries.tsx";
import { AnyPlatformIcon } from "./marks.tsx";
import { Panel } from "./page.tsx";
import { LoadError } from "./states.tsx";
import { type When, WhenPicker } from "./when-picker.tsx";

const audienceChoices = Object.entries(tikTokAudiences).map(
  ([value, label]) => ({ value: value as TikTokAudience, label })
);

/** Select an account only where the platform leaves no doubt which one. */
const suggestAccounts = (
  accounts: readonly DeluluAccount[],
  platforms: readonly Platform[]
) =>
  platforms.flatMap((platform) => {
    const matches = accounts.filter((item) => item.platform === platform);
    return matches.length === 1 ? [matches[0]!.id] : [];
  });

const toggle = (list: readonly string[], id: string) =>
  list.includes(id) ? list.filter((item) => item !== id) : [...list, id];

const MediaPicker = ({
  selected,
  onChange,
}: {
  selected: readonly string[];
  onChange: (ids: string[]) => void;
}) => {
  const media = useInfiniteQuery(mediaQuery);
  const items: DeluluMedia[] =
    media.data?.pages.flatMap((page) => page.data) ?? [];
  if (media.isPending) {
    return <Skeleton className="h-20 w-full" />;
  }
  if (media.isError) {
    return (
      <p className="text-muted-foreground text-sm">
        Media did not load: {errorMessage(media.error)}
      </p>
    );
  }
  return (
    <div className="space-y-2">
      {items.length > 0 && (
        <div className="grid max-h-56 grid-cols-4 gap-2 overflow-y-auto p-0.5 sm:grid-cols-6">
          {items.map((item) => {
            const position = selected.indexOf(item.id);
            return (
              <button
                aria-label={`${item.type} from ${format(new Date(item.createdAt), "MMM d")}`}
                aria-pressed={position >= 0}
                className={cn(
                  "relative aspect-square overflow-hidden rounded-md bg-muted outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
                  position >= 0 && "ring-2 ring-primary"
                )}
                key={item.id}
                onClick={() => onChange(toggle(selected, item.id))}
                type="button"
              >
                {item.thumbnail ? (
                  <img
                    alt=""
                    className="size-full object-cover"
                    loading="lazy"
                    src={item.thumbnail}
                  />
                ) : (
                  <span className="flex size-full items-center justify-center text-muted-foreground text-xs">
                    {item.type}
                  </span>
                )}
                {item.type === "video" && (
                  <span className="absolute bottom-1 left-1 rounded-sm bg-black/60 p-0.5 text-white">
                    <Icon icon={PlayIcon} size={12} />
                  </span>
                )}
                {position >= 0 && (
                  <span className="absolute top-1 right-1 flex size-5 items-center justify-center rounded-full bg-primary text-primary-foreground text-xs">
                    {position + 1}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-x-2 text-[0.8125rem] text-muted-foreground">
        <span>
          {items.length
            ? "Pick from your Delulu library, in posting order."
            : "Your Delulu library is empty."}
        </span>
        <a
          className="text-foreground underline underline-offset-4"
          href={`${deluluUrl}/post`}
          rel="noreferrer"
          target="_blank"
        >
          Upload in Delulu
        </a>
        <Button
          disabled={media.isFetching}
          onClick={() =>
            media.hasNextPage ? media.fetchNextPage() : media.refetch()
          }
          size="sm"
          variant="ghost"
        >
          {media.hasNextPage ? "Show more" : "Refresh"}
        </Button>
      </div>
    </div>
  );
};

const SendForm = ({
  content,
  accounts,
  onDone,
}: {
  content: Content;
  accounts: readonly DeluluAccount[];
  onDone: () => void;
}) => {
  const [accountIds, setAccountIds] = useState(() =>
    suggestAccounts(accounts, content.platforms)
  );
  const [text, setText] = useState(
    // For written posts the script is the post. For video it never is.
    content.caption ||
      (content.format === "post" || content.format === "thread"
        ? content.script
        : "")
  );
  const [sendId, setSendId] = useState(() => attemptId(content.id));
  const [mediaIds, setMediaIds] = useState<string[]>([]);
  const [when, setWhen] = useState<When>({ mode: "publish_now" });
  const { mode } = when;
  const [audience, setAudience] = useState<TikTokAudience | null>(null);

  const needsAudience = accounts.some(
    (item) => item.platform === "TIKTOK" && accountIds.includes(item.id)
  );
  const problem = [
    [!accountIds.length, "Choose at least one account"],
    [!(text.trim() || mediaIds.length), "Add some text or media"],
    [needsAudience && !audience, "Choose who can see this on TikTok"],
    [
      when.mode === "schedule" && when.time.getTime() <= Date.now(),
      "Pick a time in the future",
    ],
  ].find(([wrong]) => wrong)?.[1] as string | undefined;

  const send = useMutation({
    mutationFn: () => {
      startAttempt(content.id, sendId);
      return api.post<Delivery>(`/content/${content.id}/deliveries`, {
        id: sendId,
        mode,
        accountIds,
        text,
        mediaIds,
        ...(when.mode === "schedule"
          ? { scheduledAt: when.time.toISOString() }
          : {}),
        ...(needsAudience && audience ? { tikTokAudience: audience } : {}),
      } satisfies SendRequest);
    },
    onSuccess: (delivery) => {
      endAttempt(content.id);
      refreshDeliveries(content.id);
      if (delivery.state === "rejected") {
        setSendId(crypto.randomUUID());
        toast.error(delivery.error ?? "Delulu did not accept this");
        return;
      }
      onDone();
      if (delivery.state === "unconfirmed") {
        toast.warning("Delulu has not confirmed this yet");
      } else if (delivery.postStatus === "pending_review") {
        toast.success("Sent for approval in Delulu");
      } else {
        toast.success(
          mode === "draft"
            ? "Draft saved in Delulu"
            : mode === "schedule"
              ? "Scheduled"
              : "Posting now"
        );
      }
    },
    onError: (error) => {
      // These say what became of the attempt. After anything else it may still
      // be on its way.
      if (
        error instanceof ApiError &&
        (error.code === "already_sent" || error.code === "dismissed")
      ) {
        endAttempt(content.id);
      }
      refreshDeliveries(content.id);
      toast.error(errorMessage(error));
    },
  });

  if (!accounts.length) {
    return (
      <Panel className="p-4 text-muted-foreground text-sm">
        Your Delulu workspace has no connected social accounts yet.{" "}
        <a
          className="text-foreground underline underline-offset-4"
          href={`${deluluUrl}/socials`}
          rel="noreferrer"
          target="_blank"
        >
          Connect one in Delulu
        </a>
      </Panel>
    );
  }
  const count = accountIds.length;
  const target = count === 1 ? "1 account" : `${count} accounts`;
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!(problem || send.isPending)) {
          send.mutate();
        }
      }}
    >
      <Panel className="overflow-hidden">
        <fieldset className="flex flex-wrap gap-2 px-4 pt-4">
          <legend className="sr-only">Accounts</legend>
          {accounts.map((account) => {
            const selected = accountIds.includes(account.id);
            return (
              <Button
                aria-pressed={selected}
                className={cn(
                  "max-w-full",
                  !selected && "text-muted-foreground"
                )}
                key={account.id}
                onClick={() => setAccountIds(toggle(accountIds, account.id))}
                type="button"
                variant="outline"
              >
                <AnyPlatformIcon platform={account.platform} />
                <span className="truncate">{account.name}</span>
              </Button>
            );
          })}
        </fieldset>
        <textarea
          aria-label="Post text"
          className="auto-grow block max-h-[40vh] min-h-36 w-full bg-transparent px-4 pt-3.5 pb-4 text-[0.9375rem] leading-relaxed outline-none placeholder:text-muted-foreground max-md:text-base"
          onChange={(event) => setText(event.target.value)}
          placeholder="What do you want to say?"
          value={text}
        />
        <div className="px-4 pb-3">
          <MediaPicker onChange={setMediaIds} selected={mediaIds} />
        </div>
        <div className="divide-y border-t">
          {needsAudience && (
            <ChoiceMenu
              choices={audienceChoices}
              className={cn(rowTriggerStyle, "rounded-none")}
              label="TikTok audience"
              onChange={setAudience}
              value={audience as TikTokAudience}
            >
              <span className="text-muted-foreground">TikTok audience</span>
              <span className="ml-auto truncate font-medium">
                {audience ? tikTokAudiences[audience] : "Choose"}
              </span>
              <Icon
                className="text-muted-foreground"
                icon={ArrowDown01Icon}
                size={14}
              />
            </ChoiceMenu>
          )}
          <WhenPicker onChange={setWhen} value={when} />
        </div>
      </Panel>
      <DialogFooter className="px-3 pt-2.5 pb-2 sm:items-center">
        {problem && (
          <p className="flex-1 text-muted-foreground text-sm max-sm:text-center">
            {problem}
          </p>
        )}
        <Button disabled={Boolean(problem) || send.isPending} type="submit">
          {send.isPending
            ? "Sending"
            : mode === "draft"
              ? "Save draft in Delulu"
              : `${mode === "schedule" ? "Schedule to" : "Post to"} ${target}`}
        </Button>
      </DialogFooter>
    </form>
  );
};

export const SendDialog = ({
  content,
  open,
  onOpenChange,
}: {
  content: Content;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) => {
  const accounts = useQuery({ ...accountsQuery, enabled: open });
  const returnFocus = useReturnFocus(open);
  // Start fresh each time, so an old choice never decides where a post goes.
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (open) {
      setAttempt((value) => value + 1);
    }
  }, [open]);

  const body = () => {
    if (accounts.isError) {
      return (
        <Panel>
          <LoadError error={accounts.error} retry={() => accounts.refetch()} />
        </Panel>
      );
    }
    if (!accounts.data) {
      return (
        <Panel className="p-4">
          <Skeleton className="h-48 w-full" />
        </Panel>
      );
    }
    return (
      <SendForm
        accounts={accounts.data}
        content={content}
        key={attempt}
        onDone={() => onOpenChange(false)}
      />
    );
  };

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto outline-none sm:max-w-xl"
        onCloseAutoFocus={returnFocus}
        // The form is still loading, so focus would land on Close.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (event.currentTarget as HTMLElement).focus();
        }}
      >
        <DialogHeader className="gap-1 px-3 pt-2.5 pr-10 pb-3 text-left">
          <DialogTitle className="text-sm">Post with Delulu</DialogTitle>
          <DialogDescription className="truncate text-[0.8125rem]">
            {content.title}
          </DialogDescription>
        </DialogHeader>
        {body()}
      </DialogContent>
    </Dialog>
  );
};
