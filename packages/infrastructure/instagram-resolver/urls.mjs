const POST_PATH = /^\/(reel|reels|p)\/([A-Za-z0-9_-]{1,100})\/?$/;

/** @param {unknown} input */
export function parseInstagramPostUrl(input) {
  if (typeof input !== "string" || input.length > 2048) return null;
  let url;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  const match = POST_PATH.exec(url.pathname);
  if (
    url.protocol !== "https:" ||
    !["instagram.com", "www.instagram.com", "m.instagram.com"].includes(
      url.hostname
    ) ||
    url.username ||
    url.password ||
    url.port ||
    !match
  )
    return null;
  const reelId = match[2];
  const kind = match[1] === "p" ? "p" : "reel";
  return { reelId, reelUrl: `https://www.instagram.com/${kind}/${reelId}/` };
}

/** @param {unknown} input */
export function parseInstagramMediaUrl(input) {
  if (typeof input !== "string") return null;
  let url;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  const allowed = ["cdninstagram.com", "fbcdn.net"].some(
    (host) => url.hostname === host || url.hostname.endsWith(`.${host}`)
  );
  return url.protocol === "https:" &&
    allowed &&
    !url.username &&
    !url.password &&
    !url.port
    ? url
    : null;
}
