import { z } from "zod";
import type { ThreadTarget } from "../../thread-checkpoint";
export interface BlueskyReceipt {
  uri: string;
  cid: string;
}

const recordUri =
  /^at:\/\/(did:(?:plc|web):[a-zA-Z0-9.:%_-]+)\/app\.bsky\.feed\.post\/([a-zA-Z0-9._:~-]+)$/;
export const validDid = /^did:(?:plc|web):[a-zA-Z0-9.:%_-]+$/;

export function isBlueskyReceipt(
  value: unknown,
  did?: string
): value is BlueskyReceipt {
  if (
    !value ||
    typeof value !== "object" ||
    !("uri" in value) ||
    typeof value.uri !== "string" ||
    !("cid" in value) ||
    typeof value.cid !== "string" ||
    !value.cid.trim()
  ) {
    return false;
  }
  const match = recordUri.exec(value.uri);
  return (
    !!match &&
    (!did || match[1] === did) &&
    match[2] !== "." &&
    match[2] !== ".."
  );
}

const identifier = z.string().regex(/^\S+$/);
export const blueskyTargetSchema = z.strictObject({
  postId: identifier,
  connectionId: identifier,
  profileId: z.string().regex(validDid),
  segmentCount: z.number().int().positive(),
});
const checkpoint = z.strictObject({
  blueskyTarget: blueskyTargetSchema.optional(),
  blueskyReceipts: z
    .array(z.strictObject({ uri: z.string(), cid: z.string() }))
    .nonempty(),
});

export function blueskyCheckpoint(
  state: Record<string, unknown>,
  target: ThreadTarget
) {
  const saved = checkpoint.safeParse(state).data;
  if (
    !saved ||
    typeof target.profileId !== "string" ||
    !validDid.test(target.profileId) ||
    typeof target.segmentCount !== "number" ||
    saved.blueskyReceipts.length > target.segmentCount
  ) {
    return;
  }
  const owner = saved.blueskyTarget;
  if (
    "blueskyTarget" in state &&
    (!owner ||
      owner.postId !== target.postId ||
      owner.connectionId !== target.connectionId ||
      owner.profileId !== target.profileId ||
      owner.segmentCount !== target.segmentCount)
  ) {
    return;
  }
  const seen = new Set<string>();
  for (const receipt of saved.blueskyReceipts) {
    if (!isBlueskyReceipt(receipt, target.profileId) || seen.has(receipt.uri)) {
      return;
    }
    seen.add(receipt.uri);
  }
  return saved;
}

export const blueskyPublication = (did: string, root: BlueskyReceipt) => ({
  platformPostId: root.uri,
  platformPostUrl: `https://bsky.app/profile/${did}/post/${root.uri.split("/").at(-1)}`,
});
