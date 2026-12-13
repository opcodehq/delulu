import { z } from "zod";
import { isPostId, type ThreadTarget } from "../../thread-checkpoint";

const id = z.string().regex(/^\S+$/);
export const articleOwner = z.strictObject({
  postId: id,
  connectionId: id,
  profileId: id,
});
const remoteId = z.string().refine(isPostId);
const receipt = z.strictObject({
  articleId: remoteId,
  articleTarget: articleOwner.optional(),
  articlePostId: remoteId.optional(),
});

// A publishingArticle marker deliberately fails the strict decoder. Older
// receipts were saved without an owner and cannot prove dispatch never began.
export function articleCheckpoint(
  state: Record<string, unknown>,
  target?: ThreadTarget
) {
  const saved = receipt.safeParse(state).data;
  if (!saved) {
    return;
  }
  const owner = saved.articleTarget;
  if (
    "articleTarget" in state &&
    (!owner ||
      owner.postId !== target?.postId ||
      owner.connectionId !== target.connectionId ||
      owner.profileId !== target.profileId)
  ) {
    return;
  }
  return saved;
}
