import type { PostView } from "@delulu/contracts";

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
