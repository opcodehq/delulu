const storyPath = /^\/stories\/[1-9][0-9]*\/?$/;
const postPath =
  /^\/(?:[a-zA-Z0-9.]+\/(?:posts|videos)\/(?:[1-9][0-9]*|pfbid[a-zA-Z0-9]+)|reel\/[1-9][0-9]*|[1-9][0-9]*_[1-9][0-9]*)\/?$/;

// Never store tracking parameters or Facebook redirect links in public receipts.
export function facebookPermalink(value: unknown, kind: "story" | "post") {
  const url = typeof value === "string" ? URL.parse(value) : null;
  if (
    !(
      url &&
      ["https://www.facebook.com", "https://facebook.com"].includes(url.origin)
    ) ||
    url.username ||
    url.password
  ) {
    return null;
  }
  const path = kind === "story" ? storyPath : postPath;
  return path.test(url.pathname) ? url.origin + url.pathname : null;
}
