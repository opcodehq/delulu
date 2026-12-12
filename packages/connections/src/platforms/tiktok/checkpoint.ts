const hasId = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.trim() === value;

export function tikTokCheckpoint(state: Record<string, unknown>) {
  const {
    tiktokPublishId: id,
    tiktokStatus: status,
    tiktokPublicPostId: postId,
  } = state;
  if (!hasId(id)) {
    return;
  }
  if (
    status === "PUBLISH_COMPLETE" &&
    (postId === undefined || hasId(postId))
  ) {
    return { status, id, postId } as const;
  }
  if (postId !== undefined) {
    return;
  }
  if (status === "INITIATED" || status === "SEND_TO_USER_INBOX") {
    return { status, id } as const;
  }
  if (status === "FAILED") {
    return { status, id, reason: state.tiktokFailReason } as const;
  }
}
