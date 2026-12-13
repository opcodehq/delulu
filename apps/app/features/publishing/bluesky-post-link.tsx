import {
  type BlueskyCard,
  blueskyCardIssue,
  parseBlueskyPost,
} from "@delulu/core/publishing/bluesky";
import type { BlueskySettings } from "@delulu/core/publishing/post";

export function BlueskyCardPreview({ card }: { card: BlueskyCard }) {
  const issue = blueskyCardIssue(card);
  if (issue) {
    return (
      <p className="text-destructive text-sm" role="alert">
        {issue}
      </p>
    );
  }
  return (
    <div className="rounded-md border p-3 text-sm [overflow-wrap:anywhere]">
      <p className="font-medium">{card.title}</p>
      {card.description && <p>{card.description}</p>}
      <a
        className="flex min-h-11 items-center underline"
        href={card.uri}
        rel="noopener noreferrer"
        target="_blank"
      >
        {card.uri}
      </a>
    </div>
  );
}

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
