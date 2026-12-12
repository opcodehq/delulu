const videoIdPattern = /^[a-zA-Z0-9_-]+$/;
export const validVideoId = (id: unknown): id is string =>
  typeof id === "string" && videoIdPattern.test(id);

export function validUploadSession(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    value.trim() !== value ||
    !URL.canParse(value)
  ) {
    return false;
  }
  const url = new URL(value);
  return (
    url.origin === "https://www.googleapis.com" &&
    !url.username &&
    !url.password &&
    url.pathname.startsWith("/upload/") &&
    !url.hash
  );
}

export function canResumeYouTube(state: Record<string, unknown>) {
  return state.youtubeVideoId === undefined
    ? validUploadSession(state.youtubeUploadUrl)
    : validVideoId(state.youtubeVideoId);
}
