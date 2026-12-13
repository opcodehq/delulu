const hasId = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.trim() === value;

const digits = /^[1-9][0-9]*$/;
export const isTikTokPostId = (value: unknown): value is string =>
  typeof value === "string" && digits.test(value);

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
    (postId === undefined || isTikTokPostId(postId))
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

const usernamePattern = /^[a-zA-Z0-9._]+$/;

export function tikTokPublication(
  publishId: string,
  publicPostId: string | null | undefined,
  username: unknown
) {
  return {
    platformPostId: publicPostId ?? publishId,
    platformPostUrl:
      publicPostId &&
      typeof username === "string" &&
      usernamePattern.test(username)
        ? `https://www.tiktok.com/@${username}/video/${publicPostId}`
        : "",
  };
}
