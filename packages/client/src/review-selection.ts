import type { PostView } from "@delulu/contracts";

import type { ApiClient } from "./client.js";
import type { EffectRunner } from "./effect.js";

type Post = typeof PostView.Type;
interface ReviewGroup {
  group: Post["groups"][number];
  targets: Post["targets"][number][];
}

/** Match by group ID. The editor draft and unassigned captions are never review content. */
export function reviewSelection(post: Post) {
  const revision = post.selectedRevisionId;
  if (!(revision && post.selectedGroups && post.targets.length)) {
    return null;
  }
  const byId = new Map<string, ReviewGroup>();
  for (const group of post.selectedGroups) {
    if (byId.has(group.id)) {
      return null;
    }
    byId.set(group.id, { group, targets: [] });
  }
  for (const target of post.targets) {
    const entry = byId.get(target.groupId);
    if (!entry?.group.segments.length || target.revisionId !== revision) {
      return null;
    }
    entry.targets.push(target);
  }
  return Array.from(byId.values()).filter(({ targets }) => targets.length);
}

export async function previewPostReview(
  client: ApiClient,
  run: EffectRunner["run"],
  params: { workspaceId: string; postId: string },
  expectedRevisionId?: string
) {
  const { workspaceId, postId } = params;
  const review = await run(client.reviews.getForPost({ params }));
  if (
    review?.postId !== postId ||
    review.status !== "pending" ||
    !review.revisionId ||
    (expectedRevisionId !== undefined &&
      review.revisionId !== expectedRevisionId)
  ) {
    return null;
  }
  const post = await run(
    client.posts.get({ params: { workspaceId, id: postId } })
  );
  if (
    post.id !== postId ||
    post.workspaceId !== workspaceId ||
    post.status !== "pending_review" ||
    post.selectedRevisionId !== review.revisionId
  ) {
    return null;
  }
  const selection = reviewSelection(post);
  if (!selection) {
    return null;
  }
  return {
    workspaceId,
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
  };
}
