"use client";

import { Button } from "@delulu/design-system/components/ui/button";
import { SidebarTrigger } from "@delulu/design-system/components/ui/sidebar";
import { Icon } from "@delulu/design-system/providers/icon";
import {
  Bookmark01Icon,
  Calendar03Icon,
  Loading03Icon,
  Sent02Icon,
  Settings01Icon,
  Share08Icon,
} from "@delulu/icons";
import { format } from "date-fns";
import { useState } from "react";
import { ShareDialog } from "@/features/publishing/share/share-dialog";
import {
  useIsMediaUploading,
  useSelectedSocialProviders,
} from "@/features/publishing/store";
import { usePostActions } from "@/features/publishing/use-post-actions";
import { usePermissions } from "@/shell/use-permissions";

interface ComposerToolbarProps {
  postId?: string;
  actionsDisabled?: boolean;
  onOpenControls?: () => void;
}

export function ComposerToolbar({
  postId,
  actionsDisabled = false,
  onOpenControls,
}: ComposerToolbarProps) {
  const actions = usePostActions();
  const selected = useSelectedSocialProviders();
  const isUploading = useIsMediaUploading();
  const { isViewer, canCreate } = usePermissions();
  const disabled =
    actionsDisabled ||
    actions.isProcessing ||
    isUploading ||
    isViewer ||
    !canCreate;
  const cannotPublish =
    disabled ||
    selected.length === 0 ||
    actions.isAtPostLimit ||
    actions.publicationStarted;
  const hasSchedule = Boolean(actions.date);
  const [shareOpen, setShareOpen] = useState(false);

  const handlePrimaryAction = () => {
    if (hasSchedule) {
      actions.handleSchedulePost();
      return;
    }
    actions.handlePostNow();
  };

  return (
    <header className="flex h-16 shrink-0 items-center justify-between gap-3 border-border/80 border-b bg-background px-2 sm:px-5">
      <div className="flex min-w-0 items-center gap-2.5">
        <SidebarTrigger
          aria-label="Open navigation"
          className="size-11 shrink-0 rounded-lg text-foreground hover:bg-muted"
        />
        <div className="min-w-0">
          <h1 className="truncate font-semibold text-[15px] tracking-tight">
            {postId ? "Edit post" : "New post"}
          </h1>
          <p className="hidden truncate text-muted-foreground text-xs sm:block">
            {isUploading
              ? "Uploading media…"
              : selected.length === 0
                ? "No channels selected"
                : `${selected.length} channel${selected.length === 1 ? "" : "s"} · ${
                    hasSchedule && actions.date
                      ? `scheduled ${format(actions.date, "MMM d, h:mm a")}`
                      : "posting now"
                  }`}
          </p>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1 sm:gap-2">
        <Button
          aria-label="Share preview"
          className="size-11 rounded-lg px-0 text-foreground sm:h-9 sm:w-auto sm:px-3"
          disabled={!postId || actionsDisabled}
          onClick={() => setShareOpen(true)}
          title={postId ? "Share preview" : "Save the post to share a preview"}
          variant="ghost"
        >
          <Icon icon={Share08Icon} size={17} />
          <span className="hidden sm:inline">Share</span>
        </Button>
        {postId && (
          <ShareDialog
            onOpenChange={setShareOpen}
            open={shareOpen}
            postId={postId}
          />
        )}

        <Button
          aria-label="Save draft"
          className="size-11 rounded-lg px-0 text-foreground sm:h-9 sm:w-auto sm:px-3"
          disabled={disabled}
          onClick={actions.handleSaveAsDraft}
          title="Save draft"
          variant="ghost"
        >
          {actions.isProcessing ? (
            <Icon className="animate-spin" icon={Loading03Icon} size={16} />
          ) : (
            <Icon icon={Bookmark01Icon} size={17} />
          )}
          <span className="hidden sm:inline">Save draft</span>
        </Button>

        <Button
          aria-label={
            actions.replacesSelectedPublication
              ? "Replace selected publication"
              : hasSchedule
                ? "Schedule post"
                : "Publish post"
          }
          className="h-11 rounded-lg px-3.5 shadow-none sm:h-9 sm:px-4"
          disabled={cannotPublish}
          onClick={handlePrimaryAction}
        >
          {actions.isProcessing ? (
            <Icon className="animate-spin" icon={Loading03Icon} size={16} />
          ) : hasSchedule ? (
            <Icon icon={Calendar03Icon} size={17} />
          ) : (
            <Icon icon={Sent02Icon} size={17} />
          )}
          <span>
            {actions.replacesSelectedPublication
              ? "Replace selection"
              : hasSchedule
                ? "Schedule"
                : "Publish"}
          </span>
        </Button>

        {onOpenControls && (
          <Button
            aria-label="Open post settings"
            className="size-11 rounded-lg text-foreground lg:hidden"
            onClick={onOpenControls}
            size="icon"
            title="Post settings"
            variant="ghost"
          >
            <Icon icon={Settings01Icon} size={19} />
          </Button>
        )}
      </div>
    </header>
  );
}
