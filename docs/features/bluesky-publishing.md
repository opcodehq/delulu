# Bluesky publishing

To quote a public post or add a reply to a thread, select a Bluesky account in the composer. In its channel options, paste the public post link, choose **Preview Bluesky post**, and check the author and text. Select **Quote post** or **Reply to post**. Previewing a different post leaves the saved choice intact until you select it. Use **Remove reference** to publish independently.

The approval dialog links to the source of the selected revision. The link opens the live Bluesky post. Delulu records the exact version using the post URI and content identifier. If the source changes or disappears before the first segment is sent, review the source again. A lookup failure never falls back to a standalone post.

## Recovering an interrupted thread

Delulu records each accepted post and uses the first and most recent receipts as the thread root and parent. For a reply to an existing thread, the original external root stays in place. Automatic recovery requires a matching post, connection, Bluesky account and segment count. If a record creation was interrupted, check the account before retrying. A partial receipt from an older worker without these identifiers also requires review after a lease expires. A complete legacy sequence can still confirm delivery for the recorded author.

## Hashtags and link cards

Write a hashtag at the start of a segment or after whitespace. Delulu marks Unicode tags such as `#café` and `＃猫` using [Bluesky rich text](https://bsky.network/docs/about-bluesky-content/post-richtext/). Numeric-only tags, oversized tags and punctuation stay in the text. A fragment inside a URL stays part of the link.

Choose **Add link card** in the Bluesky options. Supply a credential-free HTTP or HTTPS URL, title and optional description. Delulu limits those fields to 2048, 200 and 1000 characters respectively. Review the destination and wording before approval. Delulu sends that text without fetching the website or adding a thumbnail.

Include text in the first post. It can quote or reply to a public post. A card occupies the first post’s media slot. Later segments can include their own media. Choose **Remove link card** to clear it.

## Developer tools

Use a connected account, the destination workspace and a real public post link in place of these example values. These commands save drafts.

```sh
delulu post "Field notes #travel" --to bluesky --draft \
  --bluesky-card https://example.org/notes --bluesky-card-title "Field notes" \
  --bluesky-card-description "A walk along the coast"
delulu post "My take" --to bluesky --draft \
  --bluesky-quote https://bsky.app/profile/author.example/post/3k43tv4rft22g
delulu post "More context" --to bluesky --draft --bluesky-languages en \
  --bluesky-reply https://bsky.app/profile/author.example/post/3k43tv4rft22g
```

Use the same card options on `delulu edit` or pass `--clear-bluesky-card`. MCP accepts the card object below as `blueskyCard`. Omit it on edit to retain the saved card or pass `null` to clear it.

Use the same quote or reply option on `delulu edit`. Clear a saved choice with `delulu edit post_aaaaaaaaaaaa --clear-bluesky-reference`. Only one quote or reply can be set per target. Replaying a completed command uses the previously saved result.

MCP `create_post` and `update_post` accept `blueskyReference` with `kind` set to `quote` or `reply` and `link` set to a Bluesky post URL or DID-based post AT URI. Omit it to keep an existing choice. Pass `null` to clear it. Use account read access for resolution and post write access for saving.

## HTTP and SDKs

Use `connections.blueskyPost` or send a GET request to `/v1/workspaces/{workspaceId}/connections/{id}/bluesky-post` with a URL-encoded `link` query parameter. The operation requires `accounts:read` and an active Bluesky connection in that workspace. The lookup sends no workspace credentials to the public Bluesky service.

Show the returned `handle` and `text` to the author. Use the returned `post` and `root` objects unchanged in the target settings.

```ts
const settings = {
  platform: "BLUESKY",
  values: {
    card: { uri: "https://example.org/notes", title: "Field notes" },
    languages: ["en"],
    reference: { kind: "reply", post: result.post, root: result.root },
  },
} as const
```

Each object contains a DID-based URI and CID. For a top-level source, the root is the source itself. The publisher checks both references again at delivery. For a reply thread, later segments keep the external root and reply to the last confirmed segment. For a quote thread, only the first segment embeds the quote. It can also carry images or video. These records follow the [Bluesky post reference format](https://bsky.network/docs/about-bluesky-content/posts/).

## Workspace analytics

Choose Bluesky in Analytics or use the same connection ID with `analytics.insights`, the MCP tool `get_insights` or the CLI. The caller needs `stats:read` in the workspace.

```sh
delulu insights "$CONNECTION_ID" --days 7 --csv bluesky.csv
```

The report compares completed UTC days with the previous period of equal length. It uses the [public Bluesky AppView](https://docs.bsky.app/docs/api/app-bsky-feed-get-feed) and the [getPosts lookup](https://github.com/bluesky-social/atproto/blob/main/lexicons/app/bsky/feed/getPosts.json) without sending the connection token. It includes only unambiguous deliveries from this workspace and connection. For a thread, it measures the first post.

Each post contributes its lifetime likes, replies, reposts and quotes to the day it was delivered. Older posts have had longer to accumulate interactions. The chart cannot tell you when an interaction occurred. Each period samples up to 25 recent deliveries. The current ranking shows up to ten posts.

- A missing post or counter makes its day's total unavailable. The earliest days through the first omitted delivery are also unavailable if the sample is capped. An incomplete period has no total or percentage comparison.
- A period with no eligible posts shows no data. In a populated period, days without deliveries have zero interactions on newly delivered posts.
- Views, reach, new followers and profile views are unavailable. A measured zero stays zero.
- Reports are fresh for one hour. Changes to the selected deliveries invalidate cached results. A transient provider failure may return a retained report marked stale.

## Verification limits

The tests use simulated provider responses. Before enabling live use, check an authorized account, media processing, quote rendering, a nested reply, source deletion and restart recovery. Check tags, card rendering and quote combinations on-device. Thread reply restrictions remain unavailable.
