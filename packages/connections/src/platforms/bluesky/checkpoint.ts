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
export function canResumeBluesky(state: Record<string, unknown>) {
  const receipts = state.blueskyReceipts;
  return (
    state.blueskyCreating === undefined &&
    Array.isArray(receipts) &&
    receipts.length > 0 &&
    receipts.every((item) => isBlueskyReceipt(item))
  );
}
