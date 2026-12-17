"use client";

import { invalidateWorkspaceResource, reviewSelection } from "@delulu/client";
import type { GoogleBusinessSettings } from "@delulu/core/publishing/google-business";
import {
  linkedInAudienceLabels,
  linkedInPollLabels,
} from "@delulu/core/publishing/linkedin";
import { threadsReplyLabels } from "@delulu/core/publishing/threads";
import { parseTwitterPostId } from "@delulu/core/publishing/twitter";
import { youtubeVideoTitle } from "@delulu/core/publishing/youtube";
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
import {
  businessButtons,
  businessTopics,
} from "@/features/publishing/google-business-options";
import { tikTokAudienceLabels } from "@/features/publishing/tiktok-audiences";
import type { PostView } from "@/shared/workspace-views";
import { useApiClient } from "@/shell/providers/api-client";
import { useWorkspaceSelection } from "@/shell/providers/workspace";
import {
  useMutationAtom,
  useResourceAtom,
  useResourceRegistry,
} from "@/shell/state/resources";
import { usePermissions } from "@/shell/use-permissions";
import { BlueskyPostLink } from "../bluesky-post-link";
import { LinkCardPreview } from "../link-card";
import { LinkedInMentions } from "../linkedin-mentions";
import { LinkedInSource } from "../linkedin-reshare";
import { normalizePlatform, platformLabel } from "../social-platform";
import { twitterReplyLabels } from "../twitter-audiences";
import { youtubeVisibility } from "../youtube-visibility";

type TimingDecision =
  | { missedSlot: "publish_now" }
  | { missedSlot: "reschedule"; scheduledAt: string };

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
  const pendingRevision =
    revisionId === undefined
      ? review.data?.postId === postId && review.data.status === "pending"
        ? review.data.revisionId
        : undefined
      : revisionId;
  const openReview = (action: "approve" | "reject") => {
    if (!pendingRevision) {
      return;
    }
    setViewedRevisionId(pendingRevision);
    setShowDialog(action);
  };
  const selectionChanged = Boolean(
    selectedPost.data &&
      (selectedPost.data.id !== postId ||
        selectedPost.data.workspaceId !== workspaceId ||
        selectedPost.data.selectedRevisionId !== viewedRevisionId ||
        pendingRevision !== viewedRevisionId)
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

  const handleReview = async (
    status: "APPROVED" | "REJECTED",
    timing?: TimingDecision
  ) => {
    if (status === "REJECTED" && !comment.trim()) {
      toast.error("Please provide a reason for declining");
      return;
    }
    setIsProcessing(true);
    try {
      if (!workspaceId) {
        throw new Error("Select a workspace before reviewing");
      }
      if (!viewedRevisionId || previewUnavailable) {
        throw new Error("Reload the selected revision before reviewing");
      }
      await reviewPostMutation.mutateAsync(
        status === "APPROVED"
          ? {
              action: "approve",
              ...timing,
              expectedRevisionId: viewedRevisionId,
              ...(comment.trim() ? { comment: comment.trim() } : {}),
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

  return (
    <>
      <div
        className={
          compact ? "flex items-center gap-1.5" : "flex items-center gap-2"
        }
      >
        <Button
          className="gap-1.5 max-sm:min-h-11"
          disabled={isProcessing || !workspaceId || !pendingRevision}
          onClick={() => openReview("approve")}
          size="sm"
        >
          <Icon icon={Tick01Icon} size={14} />
          Approve
        </Button>
        <Button
          className="gap-1.5 max-sm:min-h-11"
          disabled={isProcessing || !workspaceId || !pendingRevision}
          onClick={() => openReview("reject")}
          size="sm"
          variant="outline"
        >
          <Icon icon={CancelCircleIcon} size={14} />
          Decline
        </Button>
      </div>
      {showDialog && (
        <ReviewDialog
          comment={comment}
          isProcessing={isProcessing || previewUnavailable}
          onClose={() => {
            setShowDialog(null);
            setComment("");
          }}
          onCommentChange={setComment}
          onConfirm={(timing) =>
            handleReview(
              showDialog === "approve" ? "APPROVED" : "REJECTED",
              timing
            )
          }
          post={selectedPost.data}
          selectionChanged={selectionChanged}
          type={showDialog}
        />
      )}
    </>
  );
}

function BusinessReview({
  connectionId,
  settings,
}: {
  connectionId: string;
  settings: GoogleBusinessSettings;
}) {
  const { canViewAccounts } = usePermissions();
  const { workspaceId } = useWorkspaceSelection();
  const { resources } = useApiClient();
  const connections = useResourceAtom({
    ...resources.connections.all(workspaceId ?? ""),
    enabled: Boolean(workspaceId && canViewAccounts),
    suspense: false,
    throwOnError: false,
    staleTime: 60_000,
  });
  const location =
    canViewAccounts && workspaceId
      ? connections.data?.data.find(
          (item) =>
            item.id === connectionId && item.platform === "GOOGLE_BUSINESS"
        )
      : undefined;
  const topic = businessTopics.find(
    (item) => item.value === settings.topicType
  );
  const button = businessButtons.find(
    (item) => item.value === settings.callToActionType
  );
  return (
    <div className="space-y-1 text-sm [overflow-wrap:anywhere]">
      <p className="font-medium">Google Business Profile · {topic?.label}</p>
      {location && (
        <p>
          {location.displayName ?? "Location"} · {location.profileId}
        </p>
      )}
      <p>Connection · {connectionId}</p>
      {settings.languageCode && <p>Language · {settings.languageCode}</p>}
      {settings.topicType !== "STANDARD" && (
        <>
          <p className="font-medium">{settings.eventTitle}</p>
          <p>
            Location time · {settings.eventStart?.replace("T", " ")} –{" "}
            {settings.eventEnd?.replace("T", " ")}
          </p>
        </>
      )}
      {settings.topicType === "OFFER" ? (
        <>
          {settings.offerCouponCode && (
            <p>Coupon · {settings.offerCouponCode}</p>
          )}
          {settings.offerRedeemUrl && <p>Redeem · {settings.offerRedeemUrl}</p>}
          {settings.offerTerms && (
            <p className="whitespace-pre-wrap">{settings.offerTerms}</p>
          )}
        </>
      ) : (
        button && (
          <p>
            {button.label}
            {button.value !== "CALL" &&
              settings.callToActionUrl &&
              ` · ${settings.callToActionUrl}`}
          </p>
        )
      )}
    </div>
  );
}

function PollReview({
  question,
  options,
  duration,
}: {
  question?: string;
  options: readonly string[];
  duration: string;
}) {
  return (
    <div className="space-y-1 break-words text-sm">
      {question && <p className="font-medium">{question}</p>}
      <ol className="list-inside list-decimal">
        {options.map((choice, index) => (
          <li key={index + "-" + choice}>{choice}</li>
        ))}
      </ol>
      <p>Poll duration · {duration}</p>
    </div>
  );
}

function disclosure(value?: boolean) {
  return value === undefined ? "Unspecified" : value ? "Yes" : "No";
}

function ReviewDestination({
  settings,
  connectionId,
}: {
  connectionId: string;
  settings: PostView["targets"][number]["settings"];
}) {
  if (settings.platform === "SNAPCHAT") {
    return (
      <p className="font-medium text-sm">
        Snapchat Spotlight · {settings.values.locale}
      </p>
    );
  }
  if (settings.platform === "GOOGLE_BUSINESS") {
    return (
      <BusinessReview connectionId={connectionId} settings={settings.values} />
    );
  }
  if (settings.platform === "FACEBOOK") {
    const { shareToStory, privacy, destinationLink } = settings.values;
    return (
      <div className="space-y-1 text-sm [overflow-wrap:anywhere]">
        <p>
          Facebook Page {shareToStory ? "Story" : "post"} ·{" "}
          {privacy === "PUBLIC" ? "Public" : "Unsupported audience"}
        </p>
        {destinationLink && <p>Page link · {destinationLink}</p>}
      </div>
    );
  }
  if (settings.platform === "INSTAGRAM") {
    const { shareToStory, shareToFeed, trialReels, graduationStrategy } =
      settings.values;
    if (shareToStory) {
      return <p className="text-sm">Instagram Story</p>;
    }
    return (
      <div className="space-y-1 text-sm">
        {trialReels ? (
          <p>
            Trial Reel ·{" "}
            {graduationStrategy === "MANUAL"
              ? "Manual sharing"
              : "Automatic sharing based on performance"}
          </p>
        ) : (
          <p>Instagram feed post or Reel</p>
        )}
        <p>Share Reel to feed · {disclosure(shareToFeed)}</p>
      </div>
    );
  }
  if (settings.platform === "THREADS") {
    const { replyControl, topicTag, previewLink } = settings.values;
    return (
      <div className="space-y-1 text-sm [overflow-wrap:anywhere]">
        <p>Who can reply · {threadsReplyLabels[replyControl]}</p>
        {topicTag && <p>First post topic · {topicTag}</p>}
        {previewLink && <p>First post preview · {previewLink}</p>}
      </div>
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
  if (settings.platform === "YOUTUBE") {
    const {
      privacy,
      madeForKids,
      containsSyntheticMedia,
      hasPaidProductPlacement,
      category,
      ageRestriction,
    } = settings.values;
    return (
      <div className="space-y-1 text-sm">
        <p>YouTube visibility · {youtubeVisibility[privacy]}</p>
        <p>Made for kids · {disclosure(madeForKids)}</p>
        <p>
          Altered or synthetic content · {disclosure(containsSyntheticMedia)}
        </p>
        <p>Paid product placement · {disclosure(hasPaidProductPlacement)}</p>
        {category && (
          <p>
            Category · {category.id} ({category.regionCode})
          </p>
        )}
        {ageRestriction && (
          <p className="text-destructive">
            This upload cannot apply an age restriction.
          </p>
        )}
      </div>
    );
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
  if (settings.platform === "TWITTER") {
    const {
      format,
      articleTitle,
      replyToTweetId,
      quoteTweetId,
      replyRestriction,
      poll,
    } = settings.values;
    if (format === "article") {
      return (
        <p className="font-medium text-sm [overflow-wrap:anywhere]">
          X Article · {articleTitle}
        </p>
      );
    }
    const source = replyToTweetId ?? quoteTweetId;
    const id = source && parseTwitterPostId(source);
    return (
      <div className="space-y-1 text-sm [overflow-wrap:anywhere]">
        {id && (
          <a
            className="flex min-h-11 items-center underline"
            href={`https://x.com/i/status/${id}`}
            rel="noopener noreferrer"
            target="_blank"
          >
            {replyToTweetId ? "Reply to" : "Quote"} X post {id}
          </a>
        )}
        <p>{twitterReplyLabels[replyRestriction]}</p>
        {poll && (
          <PollReview
            duration={poll.durationMinutes + " minutes"}
            options={poll.options}
          />
        )}
      </div>
    );
  }
  if (settings.platform === "LINKEDIN" && settings.values.poll) {
    const { question, options, duration } = settings.values.poll;
    return (
      <PollReview
        duration={linkedInPollLabels[duration]}
        options={options}
        question={question}
      />
    );
  }
  if (settings.platform === "LINKEDIN" && settings.values.card) {
    return <LinkCardPreview card={settings.values.card} platform="LinkedIn" />;
  }
  if (settings.platform === "FARCASTER") {
    const channel = settings.values.channelId?.trim();
    return (
      <p className="break-all text-sm">
        {channel ? "Farcaster channel · " + channel : "Farcaster home feed"}
      </p>
    );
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

function ReviewGroup({
  group,
  targets,
}: {
  group: PostView["groups"][number];
  targets: PostView["targets"];
}) {
  const hasYouTube = targets.some(
    ({ settings }) => settings.platform === "YOUTUBE"
  );
  return (
    <fieldset className="min-w-0 space-y-2 border-t pt-2">
      <legend className="sr-only">Publication content</legend>
      {targets.map(({ id, settings, connectionId, scheduledAt }) => (
        <React.Fragment key={id}>
          {settings.platform !== "GOOGLE_BUSINESS" && (
            <p className="break-all font-medium text-sm">
              {platformLabel(normalizePlatform(settings.platform))} ·{" "}
              {connectionId}
            </p>
          )}
          <p className="text-sm">
            {scheduledAt ? (
              <time dateTime={scheduledAt}>
                {new Date(scheduledAt).toUTCString()}
              </time>
            ) : (
              "Publishes immediately on approval"
            )}
          </p>
          {settings.platform === "LINKEDIN" && (
            <p className="text-sm">
              LinkedIn audience ·{" "}
              {linkedInAudienceLabels[settings.values.visibility]}
              {settings.values.disableResharing ? " · Resharing disabled" : ""}
            </p>
          )}
          {settings.platform === "LINKEDIN" && settings.values.mentions && (
            <LinkedInMentions
              mentions={settings.values.mentions}
              text={group.segments[0]?.text ?? ""}
            />
          )}
          <ReviewDestination connectionId={connectionId} settings={settings} />
        </React.Fragment>
      ))}
      {group.segments.map((segment, index) => (
        <div className="space-y-1 text-sm" key={`${group.id}:${index}`}>
          {hasYouTube ? (
            <p className="font-medium [overflow-wrap:anywhere]">
              YouTube title · {youtubeVideoTitle(segment)}
            </p>
          ) : (
            segment.title && <p className="font-medium">{segment.title}</p>
          )}
          <p className="whitespace-pre-wrap">{segment.text || "No text"}</p>
          {hasYouTube && segment.tags?.length ? (
            <p className="[overflow-wrap:anywhere]">
              YouTube tags · {segment.tags.join(" · ")}
            </p>
          ) : null}
          {segment.media.length > 0 && (
            <p className="text-muted-foreground">
              {segment.media.length} media attachment(s)
            </p>
          )}
          {segment.media.map(
            (attachment, position) =>
              attachment.altText && (
                <p
                  className="whitespace-pre-wrap [overflow-wrap:anywhere]"
                  key={`${attachment.id}:${position}`}
                >
                  Attachment {position + 1} description · {attachment.altText}
                </p>
              )
          )}
        </div>
      ))}
    </fieldset>
  );
}

function ReviewDialog({
  type,
  comment,
  isProcessing,
  onClose,
  onConfirm,
  onCommentChange,
  post,
  selectionChanged,
}: {
  type: "approve" | "reject";
  post: PostView | undefined;
  selectionChanged: boolean;
  comment: string;
  isProcessing: boolean;
  onClose: () => void;
  onConfirm: (timing?: TimingDecision) => void;
  onCommentChange: (v: string) => void;
}) {
  const isReject = type === "reject";
  const selection = post && reviewSelection(post);
  const incomplete = selection === null;
  const [now, setNow] = React.useState(Date.now);
  const [choice, setChoice] = React.useState<TimingDecision["missedSlot"]>();
  const [time, setTime] = React.useState("");
  const times =
    post?.targets.flatMap((t) =>
      t.scheduledAt ? [Date.parse(t.scheduledAt)] : []
    ) ?? [];
  const missed =
    !(isReject || selectionChanged || incomplete) &&
    times.some((t) => t <= now);
  const replacement =
    choice === "reschedule" ? Date.parse(time + "Z") : Number.NaN;
  const next = Math.min(...[...times, replacement].filter((t) => t > now));
  React.useEffect(() => {
    if (isReject || !Number.isFinite(next)) {
      return;
    }
    const timer = window.setTimeout(
      () => {
        setNow(Date.now());
        if (next !== replacement) {
          setChoice(undefined);
        }
      },
      Math.min(2_147_483_647, Math.max(0, next - Date.now()))
    );
    return () => window.clearTimeout(timer);
  }, [next, isReject, now, replacement]);
  const timing: TimingDecision | undefined =
    choice === "publish_now"
      ? { missedSlot: choice }
      : choice === "reschedule" && replacement > now
        ? {
            missedSlot: choice,
            scheduledAt: new Date(replacement).toISOString(),
          }
        : undefined;

  return (
    <Dialog onOpenChange={(open) => !open && onClose()} open>
      <DialogContent className="max-h-[90dvh] max-w-md overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {isReject ? "Decline post" : "Approve post"}
          </DialogTitle>
        </DialogHeader>
        <div className="max-h-[min(42dvh,24rem)] space-y-2 overflow-y-auto rounded-md border p-3 [overflow-wrap:anywhere]">
          <p className="font-medium text-sm">Selected publication</p>
          {selectionChanged ? (
            <p className="text-red-700 text-sm dark:text-red-400">
              The selected revision changed. Close this dialog and review it
              again.
            </p>
          ) : incomplete ? (
            <p className="text-red-700 text-sm dark:text-red-400" role="alert">
              Selected content is missing for one or more destinations. Reload
              the post before approving.
            </p>
          ) : selection ? (
            selection.map(({ group, targets }) => (
              <ReviewGroup group={group} key={group.id} targets={targets} />
            ))
          ) : (
            <p className="text-muted-foreground text-sm">
              Loading selected content…
            </p>
          )}
        </div>
        {missed && (
          <fieldset className="min-w-0 text-sm" disabled={isProcessing}>
            <legend className="font-medium">Missed scheduled time</legend>
            <p className="text-muted-foreground">
              Choose what happens to overdue posts. Future times stay unchanged.
            </p>
            <div className="flex flex-wrap gap-x-5">
              {(["publish_now", "reschedule"] as const).map((option) => (
                <label
                  className="flex min-h-11 items-center gap-2"
                  key={option}
                >
                  <input
                    checked={choice === option}
                    name="missed-slot"
                    onChange={() => setChoice(option)}
                    type="radio"
                  />
                  {option === "publish_now" ? "Publish now" : "Reschedule"}
                </label>
              ))}
            </div>
            {choice === "reschedule" && (
              <label className="block">
                New time (UTC)
                <input
                  className="mt-1 block min-h-11 w-full min-w-0 rounded-md border bg-background px-3"
                  onChange={(event) => setTime(event.target.value)}
                  type="datetime-local"
                  value={time}
                />
              </label>
            )}
            {choice === "reschedule" && time && !timing && (
              <p className="text-destructive" role="alert">
                Choose a future time.
              </p>
            )}
          </fieldset>
        )}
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
          <Button className="max-sm:min-h-11" onClick={onClose} variant="ghost">
            Cancel
          </Button>
          <Button
            className="max-sm:min-h-11"
            disabled={
              isProcessing ||
              (!isReject && incomplete) ||
              (isReject && !comment.trim()) ||
              (missed && !timing)
            }
            onClick={() => onConfirm(missed ? timing : undefined)}
            variant={isReject ? "destructive" : "default"}
          >
            {isReject ? "Decline" : "Approve"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
