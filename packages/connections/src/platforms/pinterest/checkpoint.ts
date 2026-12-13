const digits = /^\d+$/;
export const maxPolls = 30;
export function pinterestCheckpoint(state: Record<string, unknown>) {
  const {
    pinterestMediaId: mediaId,
    pinterestBoardId: boardId,
    pinterestConnectionId: connectionId,
    pinterestPolls: polls,
  } = state;
  if (
    typeof mediaId === "string" &&
    digits.test(mediaId) &&
    typeof boardId === "string" &&
    digits.test(boardId) &&
    typeof connectionId === "string" &&
    connectionId.trim() &&
    typeof polls === "number" &&
    Number.isInteger(polls) &&
    polls >= 0 &&
    polls < maxPolls &&
    state.pinterestCreating === undefined
  ) {
    return { mediaId, boardId, connectionId, polls };
  }
}
