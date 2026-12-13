import { parseBlueskyPost } from "@delulu/core/publishing/bluesky";
import type { BlueskySettings } from "@delulu/core/publishing/post";

export function BlueskyPostLink({
  value,
}: {
  value: NonNullable<BlueskySettings["reference"]>;
}) {
  const current = parseBlueskyPost(value.post.uri);
  if (!current) {
    return <p role="alert">Invalid Bluesky post reference</p>;
  }
  return (
    <>
      <p className="font-medium text-sm">
        {value.kind === "quote" ? "Quoting" : "Replying to"}
      </p>
      <a
        className="block min-h-11 break-all text-sm underline"
        href={`https://bsky.app/profile/${current.actor}/post/${current.key}`}
        rel="noreferrer"
        target="_blank"
      >
        {value.post.uri}
      </a>
    </>
  );
}
