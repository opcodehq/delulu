const key = (contentId: string) => `pipeline:sending:${contentId}`;

/**
 * The ID of the last send from this browser that never got an answer, or a new
 * one. It outlives the form and the page, so trying again after a lost reply is
 * recognised as the same attempt.
 */
export const attemptId = (contentId: string) =>
  localStorage.getItem(key(contentId)) ?? crypto.randomUUID();

export const startAttempt = (contentId: string, id: string) =>
  localStorage.setItem(key(contentId), id);

export const endAttempt = (contentId: string) =>
  localStorage.removeItem(key(contentId));
