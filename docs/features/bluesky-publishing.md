# Bluesky quotes and replies

To quote a public post or add a reply to a thread, select a Bluesky account in the composer. In its channel options, paste the public post link, choose **Preview Bluesky post**, and check the author and text. Select **Quote post** or **Reply to post**. Previewing a different post leaves the saved choice intact until you select it. Use **Remove reference** to publish independently.

The approval dialog links to the source of the selected revision. The link opens the live Bluesky post. Delulu records the exact version using the post URI and content identifier. If the source changes or disappears before the first segment is sent, review the source again. A lookup failure never falls back to a standalone post.

## Developer tools

Use a connected account, the destination workspace and a real public post link in place of these example values. Both commands below save drafts.

```sh
delulu post "My take" --to bluesky --draft \
  --bluesky-quote https://bsky.app/profile/author.example/post/3k43tv4rft22g
delulu post "More context" --to bluesky --draft --bluesky-languages en \
  --bluesky-reply https://bsky.app/profile/author.example/post/3k43tv4rft22g
```

Use the same quote or reply option on `delulu edit`. Clear a saved choice with `delulu edit post_aaaaaaaaaaaa --clear-bluesky-reference`. Only one quote or reply can be set per target. Replaying a completed command uses the previously saved result.

MCP `create_post` and `update_post` accept `blueskyReference` with `kind` set to `quote` or `reply` and `link` set to a Bluesky post URL or DID-based post AT URI. Omit it to keep an existing choice. Pass `null` to clear it. Use account read access for resolution and post write access for saving.

## HTTP and SDKs

Use `connections.blueskyPost` or send a GET request to `/v1/workspaces/{workspaceId}/connections/{id}/bluesky-post` with a URL-encoded `link` query parameter. The operation requires `accounts:read` and an active Bluesky connection in that workspace. The lookup sends no workspace credentials to the public Bluesky service.

Show the returned `handle` and `text` to the author. Use the returned `post` and `root` objects unchanged in the target settings.

```ts
const settings = {
  platform: "BLUESKY",
  values: {
    languages: ["en"],
    reference: { kind: "reply", post: result.post, root: result.root },
  },
} as const
```

Each object contains a DID-based URI and CID. For a top-level source, the root is the source itself. The publisher checks both references again at delivery. For a reply thread, later segments keep the external root and reply to the last confirmed segment. For a quote thread, only the first segment embeds the quote. It can also carry images or video. These records follow the [Bluesky post reference format](https://bsky.network/docs/about-bluesky-content/posts/).

## Verification limits

The tests use simulated provider responses. Before enabling live use, check an authorized account, media processing, quote rendering, a nested reply, source deletion and restart recovery. External webpage preview cards and thread reply restrictions remain separate work.
