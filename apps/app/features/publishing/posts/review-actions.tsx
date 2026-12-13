"use client";

import { invalidateWorkspaceResource } from "@delulu/client";
import {
  linkedInAudienceLabels,
  linkedInPollLabels,
} from "@delulu/core/publishing/linkedin";
import { Button } from "@delulu/design-system/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@delulu/design-system/components/ui/dialog";
import { Icon } from "@delulu/design-system/providers/icon";
import { CancelCircleIcon, Tick01Icon } from "@delulu/icons";
import React from "react";
import { toast } from "sonner";
import { tikTokAudienceLabels } from "@/features/publishing/tiktok-audiences";
import type { PostView } from "@/shared/workspace-views";
import { useApiClient } from "@/shell/providers/api-client";
import { useWorkspaceSelection } from "@/shell/providers/workspace";
import {
  useMutationAtom,
  useResourceAtom,
  useResourceRegistry,
} from "@/shell/state/resources";
import { BlueskyPostLink } from "../bluesky-post-link";
import { LinkCardPreview } from "../link-card";
import { LinkedInMentions } from "../linkedin-mentions";
import { LinkedInSource } from "../linkedin-reshare";

interface ReviewActionsProps {
  postId: string;
  revisionId?: string | null;
  onReviewed?: () => void;
  compact?: boolean;
}

export function ReviewActions({
  postId,
  revisionId,
  onReviewed,
  compact = false,
}: ReviewActionsProps) {
  const [showDialog, setShowDialog] = React.useState<
    "approve" | "reject" | null
  >(null);
  const [viewedRevisionId, setViewedRevisionId] = React.useState<
    string | undefined
  >();
  const [comment, setComment] = React.useState("");
  const [isProcessing, setIsProcessing] = React.useState(false);

  const { workspaceId } = useWorkspaceSelection();
  const { resources } = useApiClient();
  const registry = useResourceRegistry();
  const review = useResourceAtom({
    ...resources.reviews.forPost(workspaceId ?? "", postId),
    enabled: Boolean(workspaceId && revisionId === undefined),
  });
  const selectedPost = useResourceAtom({
    ...resources.posts.get(workspaceId ?? "", postId),
    enabled: Boolean(workspaceId && showDialog),
  });
  const revisionReady = revisionId !== undefined || Boolean(review.data);
  const openReview = (action: "approve" | "reject") => {
    setViewedRevisionId(revisionId ?? review.data?.revisionId ?? undefined);
    setShowDialog(action);
  };
  const selectionChanged = Boolean(
    viewedRevisionId &&
      selectedPost.data &&
      selectedPost.data.selectedRevisionId !== viewedRevisionId
  );
  const previewUnavailable =
    !selectedPost.data ||
    selectedPost.isPending ||
    selectedPost.isError ||
    selectionChanged;

  const reviewPostMutation = useMutationAtom({
    ...resources.reviews.act(workspaceId ?? "", postId),
    onSuccess: async () => {
      if (!workspaceId) {
        return;
      }
      await Promise.all([
        registry.invalidateResources({
          queryKey: resources.reviews.queue(workspaceId).queryKey,
        }),
        registry.invalidateResources({
          queryKey: resources.reviews.forPost(workspaceId, postId).queryKey,
        }),
        registry.invalidateResources({
          queryKey: resources.reviews.activity(workspaceId, postId).queryKey,
        }),
        invalidateWorkspaceResource(registry, workspaceId, "posts"),
        registry.invalidateResources({
          queryKey: resources.posts.get(workspaceId, postId).queryKey,
        }),
      ]);
    },
  });

  const handleReview = async (status: "APPROVED" | "REJECTED") => {
    if (status === "REJECTED" && !comment.trim()) {
      toast.error("Please provide a reason for declining");
      return;
    }
    setIsProcessing(true);
    try {
      if (!workspaceId) {
        throw new Error("Select a workspace before reviewing");
      }
      await reviewPostMutation.mutateAsync(
        status === "APPROVED"
          ? {
              action: "approve",
              expectedRevisionId: viewedRevisionId,
              comment: comment.trim() || undefined,
            }
          : {
              action: "reject",
              expectedRevisionId: viewedRevisionId,
              reason: comment.trim(),
            }
      );
      toast.success(status === "APPROVED" ? "Post approved" : "Post declined");
      setShowDialog(null);
      setComment("");
      onReviewed?.();
    } catch (error) {
      toast.error(
        status === "APPROVED"
          ? "Failed to approve post"
          : "Failed to decline post",
        { description: error instanceof Error ? error.message : undefined }
      );
    } finally {
      setIsProcessing(false);
    }
  };

  if (compact) {
    return (
      <div className="flex items-center gap-1.5">
        <Button
          className="gap-1 px-2.5 text-xs"
          disabled={isProcessing || !workspaceId || !revisionReady}
          onClick={() => openReview("approve")}
          size="sm"
        >
          <Icon icon={Tick01Icon} size={12} />
          Approve
        </Button>
        <Button
          className="gap-1 px-2.5 text-xs"
          disabled={isProcessing || !workspaceId || !revisionReady}
          onClick={() => openReview("reject")}
          size="sm"
          variant="outline"
        >
          <Icon icon={CancelCircleIcon} size={12} />
          Decline
        </Button>
        <ReviewDialog
          comment={comment}
          groups={
            selectedPost.data?.selectedGroups ?? selectedPost.data?.groups
          }
          isProcessing={isProcessing || previewUnavailable}
          onClose={() => {
            setShowDialog(null);
            setComment("");
          }}
          onCommentChange={setComment}
          onConfirm={() =>
            handleReview(showDialog === "approve" ? "APPROVED" : "REJECTED")
          }
          selectionChanged={selectionChanged}
          targets={selectedPost.data?.targets}
          type={showDialog}
        />
      </div>
    );
  }

  return (
    <>
      <div className="flex items-center gap-2">
        <Button
          className="gap-1.5"
          disabled={isProcessing || !revisionReady}
          onClick={() => openReview("approve")}
          size="sm"
        >
          <Icon icon={Tick01Icon} size={14} />
          Approve
        </Button>
        <Button
          className="gap-1.5"
          disabled={isProcessing || !revisionReady}
          onClick={() => openReview("reject")}
          size="sm"
          variant="outline"
        >
          <Icon icon={CancelCircleIcon} size={14} />
          Decline
        </Button>
      </div>
      <ReviewDialog
        comment={comment}
        groups={selectedPost.data?.selectedGroups ?? selectedPost.data?.groups}
        isProcessing={isProcessing || previewUnavailable}
        onClose={() => {
          setShowDialog(null);
          setComment("");
        }}
        onCommentChange={setComment}
        onConfirm={() =>
          handleReview(showDialog === "approve" ? "APPROVED" : "REJECTED")
        }
        selectionChanged={selectionChanged}
        targets={selectedPost.data?.targets}
        type={showDialog}
      />
    </>
  );
}

function ReviewDestination({
  settings,
}: {
  settings: PostView["targets"][number]["settings"];
}) {
  if (settings.platform === "SNAPCHAT") {
    return (
      <p className="font-medium text-sm">
        Snapchat Spotlight · {settings.values.locale}
      </p>
    );
  }
  if (settings.platform === "PINTEREST") {
    const { boardId, boardSectionId, destinationLink } = settings.values;
    return (
      <div className="space-y-1 text-sm [overflow-wrap:anywhere]">
        <p className="font-medium">
          Pinterest board {boardId || "not selected"}
        </p>
        {boardSectionId && <p>Section {boardSectionId}</p>}
        {destinationLink && <p>Pin link · {destinationLink}</p>}
      </div>
    );
  }
  if (
    settings.platform === "LINKEDIN" &&
    settings.values.reshareOf !== undefined
  ) {
    return <LinkedInSource urn={settings.values.reshareOf} />;
  }
  if (settings.platform === "TIKTOK") {
    const {
      privacy,
      allowComments,
      allowDuet,
      allowStitch,
      isAigc,
      promotionContent,
    } = settings.values;
    const enabled = [
      allowComments && "Comments",
      allowDuet && "Duet",
      allowStitch && "Stitch",
    ].filter(Boolean);
    const disclosure = {
      NONE: "None",
      SELF: "Your brand",
      PAID: "Paid partnership",
      BOTH: "Your brand and paid partnership",
    }[promotionContent];
    return (
      <div className="space-y-1 text-sm">
        <p>TikTok audience · {tikTokAudienceLabels[privacy]}</p>
        <p>Interactions · {enabled.join(", ") || "None"}</p>
        <p>Disclosure · {disclosure}</p>
        <p>AI-generated label · {isAigc ? "On" : "Off"}</p>
      </div>
    );
  }
  if (settings.platform === "LINKEDIN" && settings.values.poll) {
    const { question, options, duration } = settings.values.poll;
    return (
      <div className="space-y-1 break-words text-sm">
        <p className="font-medium">{question}</p>
        <ol className="list-inside list-decimal">
          {options.map((choice, index) => (
            <li key={index + "-" + choice}>{choice}</li>
          ))}
        </ol>
        <p>Poll duration · {linkedInPollLabels[duration]}</p>
      </div>
    );
  }
  if (settings.platform === "LINKEDIN" && settings.values.card) {
    return <LinkCardPreview card={settings.values.card} platform="LinkedIn" />;
  }
  if (settings.platform === "BLUESKY") {
    const { reference, card } = settings.values;
    return (
      <>
        {reference && <BlueskyPostLink value={reference} />}
        {card && <LinkCardPreview card={card} platform="Bluesky" />}
      </>
    );
  }
  return null;
}

function ReviewDialog({
  type,
  comment,
  isProcessing,
  onClose,
  onConfirm,
  onCommentChange,
  groups,
  targets,
  selectionChanged,
}: {
  type: "approve" | "reject" | null;
  groups: PostView["groups"] | undefined;
  targets: PostView["targets"] | undefined;
  selectionChanged: boolean;
  comment: string;
  isProcessing: boolean;
  onClose: () => void;
  onConfirm: () => void;
  onCommentChange: (v: string) => void;
}) {
  if (!type) {
    return null;
  }

  const isReject = type === "reject";

  return (
    <Dialog onOpenChange={(open) => !open && onClose()} open>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {isReject ? "Decline post" : "Approve post"}
          </DialogTitle>
        </DialogHeader>
        <div className="max-h-60 space-y-2 overflow-y-auto rounded-md border p-3">
          <p className="font-medium text-sm">Selected publication</p>
          {!selectionChanged &&
            targets?.map(({ id, settings, groupId }) => (
              <React.Fragment key={id}>
                {settings.platform === "LINKEDIN" && (
                  <p className="text-sm">
                    LinkedIn audience ·{" "}
                    {linkedInAudienceLabels[settings.values.visibility]}
                    {settings.values.disableResharing
                      ? " · Resharing disabled"
                      : ""}
                  </p>
                )}
                {settings.platform === "LINKEDIN" &&
                  settings.values.mentions && (
                    <LinkedInMentions
                      mentions={settings.values.mentions}
                      text={
                        groups?.find((group) => group.id === groupId)
                          ?.segments[0]?.text ?? ""
                      }
                    />
                  )}
                <ReviewDestination settings={settings} />
              </React.Fragment>
            ))}
          {selectionChanged ? (
            <p className="text-destructive text-sm">
              The selected revision changed. Close this dialog and review it
              again.
            </p>
          ) : groups ? (
            groups.flatMap((group) =>
              group.segments.map((segment, index) => (
                <div className="space-y-1 text-sm" key={`${group.id}:${index}`}>
                  {segment.title && (
                    <p className="font-medium">{segment.title}</p>
                  )}
                  <p className="whitespace-pre-wrap">
                    {segment.text || "No text"}
                  </p>
                  {segment.media.length > 0 && (
                    <p className="text-muted-foreground">
                      {segment.media.length} media attachment(s)
                    </p>
                  )}
                </div>
              ))
            )
          ) : (
            <p className="text-muted-foreground text-sm">
              Loading selected content…
            </p>
          )}
        </div>
        <div className="space-y-2">
          <label
            className="text-muted-foreground text-sm"
            htmlFor="review-comment"
          >
            {isReject
              ? "Reason for declining (required)"
              : "Comment (optional)"}
          </label>
          <textarea
            className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            id="review-comment"
            onChange={(e) => onCommentChange(e.target.value)}
            placeholder={
              isReject
                ? "Explain what needs to change..."
                : "Add a note for the author..."
            }
            rows={3}
            value={comment}
          />
        </div>
        <DialogFooter>
          <Button onClick={onClose} variant="ghost">
            Cancel
          </Button>
          <Button
            disabled={isProcessing || (isReject && !comment.trim())}
            onClick={onConfirm}
            variant={isReject ? "destructive" : "default"}
          >
            {isReject ? "Decline" : "Approve"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
