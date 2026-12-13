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

export function blueskyCheckpoint(
  state: Record<string, unknown>,
  did?: string
): BlueskyReceipt[] | undefined {
  const receipts = state.blueskyReceipts;
  if (
    state.blueskyCreating !== undefined ||
    !Array.isArray(receipts) ||
    !receipts.length
  ) {
    return;
  }
  const seen = new Set<string>();
  for (const item of receipts) {
    if (!isBlueskyReceipt(item, did) || seen.has(item.uri)) {
      return;
    }
    seen.add(item.uri);
  }
  return receipts;
}

export const blueskyPublication = (did: string, root: BlueskyReceipt) => ({
  platformPostId: root.uri,
  platformPostUrl: `https://bsky.app/profile/${did}/post/${root.uri.split("/").at(-1)}`,
});
