# YouTube publishing from the CLI and MCP

Use a connected YouTube channel and a completed workspace video. These examples create a private draft. Replace the example IDs with your own. Set the audience, synthetic media and paid product placement declarations to match the video. These examples assume paid product placement. Use `false` to declare none. To clear the declaration before upload, use `--youtube-paid-placement default` or pass `null` for `youtube.hasPaidProductPlacement` on MCP edits.

## CLI

```sh
delulu accounts
delulu youtube-categories connection_aaaaaaaaaaaa US
delulu post "A day at the beach" --draft --to connection_aaaaaaaaaaaa \
  --media media_aaaaaaaaaaaa --privacy PRIVATE \
  --youtube-category US:27 --youtube-made-for-kids false \
  --youtube-synthetic-media false --youtube-paid-placement true
```

Choose an ID from the returned categories. The country selects the list to browse. It has no effect on viewer location or visibility. Omitting the category on creation uses the YouTube default. The publisher checks the category again before starting a new upload.

```sh
delulu edit post_aaaaaaaaaaaa --youtube-category default
delulu edit post_aaaaaaaaaaaa --youtube-category US:27 --privacy UNLISTED
```

An edit without a category flag keeps the existing choice. Use `--youtube-category default` to clear it. An identical completed command can replay its saved result for 24 hours. Use `--new` for an intentional repeat after intervening changes.

Use `--privacy PRIVATE`, `UNLISTED` or `PUBLIC` for a YouTube post. A newly created YouTube target defaults to public visibility. Other platforms have their own audience controls. For a private video, select only the intended YouTube channel.

## MCP

Call `list_youtube_categories` with `{"id":"connection_aaaaaaaaaaaa","regionCode":"US"}`. The hosted tool requires `accounts:read` and respects the workspace bound to the grant. Supply `workspaceId` when selecting a workspace explicitly.

Pass these arguments to `create_post` with the appropriate account, media and post permissions.

```json
{
  "intent": "draft",
  "socialProviderIds": ["connection_aaaaaaaaaaaa"],
  "content": [{
    "order": 0,
    "name": "Video",
    "text": "A day at the beach",
    "title": "Summer",
    "tags": ["Travel"],
    "media": [{"id": "media_aaaaaaaaaaaa"}]
  }],
  "youtube": {
    "privacy": "PRIVATE",
    "madeForKids": false,
    "containsSyntheticMedia": false,
    "hasPaidProductPlacement": true,
    "category": {"regionCode": "US", "id": "27"}
  }
}
```

The `youtube` object applies only to YouTube targets. For `update_post`, pass `{"id":"post_aaaaaaaaaaaa","youtube":{"category":null}}` to clear a category. An omitted property keeps its saved value. Explicit `false` updates a declaration. Omit media to keep attachments, or supply an empty array to remove them. Use the web editor to change the number of segments or replace custom channel content.

## Draft and delivery behavior

Both tools read the latest draft targets and submit the version they read. If a concurrent save wins, reload the draft and review the changes before retrying. A settings edit keeps the existing delivery selection and per-channel times. To replace the schedule explicitly, use CLI `edit --at` with an ISO timestamp or MCP `update_post` with `status` set to `SCHEDULED` and `scheduledAt` in Unix seconds. To move the selection back to draft, use CLI `edit --draft` or MCP `status` set to `SAVED` without a time. Existing review requirements still apply.

The [provider access checklist](../plans/provider-access.md) tracks live authorization, quota, thumbnail eligibility and processed video visibility. Local checks use simulated provider responses.
