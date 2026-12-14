import { reviewSelection, runEffect } from "@delulu/client";
import type { Command } from "commander";
import { CliError } from "./cli-error.js";
import { completeOperation, prepareOperation } from "./operation-journal.js";
import type { CliResult } from "./output.js";
import { type CommandContext, usageError } from "./runtime.js";

interface ReviewOptions {
  preview?: boolean;
  approve?: boolean;
  reject?: string;
  submit?: boolean;
  withdraw?: boolean;
  comment?: string;
  revision?: string;
  missedNow?: boolean;
  missedAt?: string;
  new?: boolean;
}

const timestamp =
  /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/;

function decision(options: ReviewOptions) {
  const {
    preview,
    approve,
    reject,
    submit,
    withdraw,
    comment,
    revision,
    missedNow,
    missedAt,
  } = options;
  if (
    [preview, approve, reject, submit, withdraw, comment].filter(
      (v) => v !== undefined
    ).length !== 1
  ) {
    throw usageError(
      "Choose exactly one review action: --preview, --approve, --reject, --comment, --submit, or --withdraw"
    );
  }
  if (missedNow || missedAt !== undefined) {
    if (!approve || (missedNow && missedAt !== undefined)) {
      throw usageError(
        "Use either --missed-now or --missed-at with --approve only"
      );
    }
  }
  if (approve || reject !== undefined) {
    if (!revision?.trim()) {
      throw usageError(
        "Inspect --preview first and pass --revision with the selected revision ID"
      );
    }
    const expectedRevisionId = revision.trim();
    if (reject !== undefined) {
      if (!reject.trim()) {
        throw usageError("Provide a rejection reason");
      }
      return { action: "reject", reason: reject, expectedRevisionId } as const;
    }
    const approval = { action: "approve", expectedRevisionId } as const;
    if (missedAt !== undefined) {
      const date = timestamp.exec(missedAt)?.[1];
      const time = Date.parse(missedAt);
      if (
        !(date && time > Date.now()) ||
        new Date(date).toISOString().slice(0, 10) !== date
      ) {
        throw usageError(
          "--missed-at requires a future ISO 8601 timestamp with a time zone"
        );
      }
      return {
        ...approval,
        missedSlot: "reschedule",
        scheduledAt: new Date(time).toISOString(),
      } as const;
    }
    return missedNow
      ? ({ ...approval, missedSlot: "publish_now" } as const)
      : approval;
  }
  if (revision !== undefined) {
    throw usageError("--revision applies only to approval or rejection");
  }
  if (preview) {
    if (options.new) {
      throw usageError("--preview is read-only and cannot use --new");
    }
    return null;
  }
  if (comment !== undefined) {
    if (!comment.trim()) {
      throw usageError("Provide a review comment");
    }
    return { action: "comment", comment } as const;
  }
  return submit
    ? ({ action: "submit" } as const)
    : ({ action: "withdraw" } as const);
}

function changed(postId: string) {
  return new CliError({
    code: "ConflictError",
    exitCode: 6,
    message:
      "The review no longer matches the requested revision. Inspect the pending review again.",
    next: [`delulu review ${postId} --preview`, "delulu reviews"],
  });
}

async function runReview(
  { client, workspaceId }: CommandContext,
  postId: string,
  options: ReviewOptions
): Promise<CliResult> {
  const payload = decision(options);
  const id = await workspaceId();
  const params = { workspaceId: id, postId };
  const read = () => runEffect(client.reviews.getForPost({ params }));
  if (!payload) {
    const review = await read();
    if (
      review?.postId !== postId ||
      review.status !== "pending" ||
      !review.revisionId
    ) {
      throw changed(postId);
    }
    const post = await runEffect(
      client.posts.get({ params: { workspaceId: id, id: postId } })
    );
    const selection = reviewSelection(post);
    if (
      !selection ||
      post.id !== postId ||
      post.workspaceId !== id ||
      post.status !== "pending_review" ||
      post.selectedRevisionId !== review.revisionId
    ) {
      throw changed(postId);
    }
    return {
      status: "ok",
      message: "Pending review",
      data: {
        workspaceId: id,
        postId,
        revisionId: review.revisionId,
        deliveries: selection.flatMap(({ group, targets }) =>
          targets.map(({ connectionId, scheduledAt, settings }) => ({
            connectionId,
            groupId: group.id,
            scheduledAt,
            settings,
            segments: group.segments,
          }))
        ),
      },
    };
  }
  const operation = await prepareOperation({
    command: "review",
    fingerprintValue: { ...params, payload },
    forceNew: options.new,
  });
  const result = operation.resourceId
    ? await read()
    : await runEffect(client.reviews.act({ params, payload }));
  if (
    result?.postId !== postId ||
    ((payload.action === "approve" || payload.action === "reject") &&
      (result.revisionId !== payload.expectedRevisionId ||
        result.status !==
          (payload.action === "approve" ? "approved" : "rejected")))
  ) {
    throw changed(postId);
  }
  if (!operation.resourceId) {
    await completeOperation(operation.operationId, postId);
  }
  return {
    status: "ok",
    message: `Review ${result.status}`,
    ...(operation.resourceId ? { summary: { replayed: true } } : {}),
    data: operation.resourceId
      ? result
      : {
          id: result.id,
          post: result.postId,
          state: result.status,
          revisionId: result.revisionId,
          action: payload.action,
        },
    next: [`delulu show ${postId}`, "delulu reviews"],
  };
}

export function registerReviewCommand(
  program: Command,
  run: (
    handler: (context: CommandContext) => Promise<CliResult>
  ) => Promise<void>
) {
  program
    .command("review <post-id>")
    .description("Inspect or act on a post review")
    .option(
      "--preview",
      "Show the selected revision and destination details without modifying the review"
    )
    .option(
      "--revision <id>",
      "Revision inspected with --preview, required for approval or rejection"
    )
    .option("--approve", "Approve the inspected revision")
    .option("--missed-now", "Publish overdue targets immediately on approval")
    .option(
      "--missed-at <timestamp>",
      "Move overdue targets to a future time with an explicit time zone"
    )
    .option("--reject <reason>", "Reject with a reason")
    .option("--comment <text>", "Add a review comment")
    .option("--submit", "Submit the post for review")
    .option("--withdraw", "Withdraw the review request")
    .option("--new", "Force a new review operation")
    .action((postId: string, options: ReviewOptions) =>
      run((context) => runReview(context, postId, options))
    );
}
