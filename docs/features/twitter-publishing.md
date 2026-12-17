# X publishing

X accounts support posts, threads, replies to existing posts, quotes and native Articles. X accounts sharing one content group use the same format and source post. Use separate groups for different parents.

## Reply to an existing X post

Choose **Reply to a post** in the first post’s toolbar. Paste a numeric ID or an HTTPS post link from x.com or twitter.com. Check the displayed parent ID. For [X self-serve access](https://docs.x.com/x-api/posts/manage-tweets/introduction), the original author must have mentioned the account or quoted one of its posts. Confirm eligibility for each selected account. X makes the final eligibility decision.

Use **Remove reply target** to return to a standalone post. A blank or invalid parent blocks submission. The first segment replies to the selected post. Each later segment replies to the last confirmed segment, including after recovery. A reply cannot quote a post or be an Article. Switching to Article removes the parent.

For the API and SDKs, set `settings.values.replyToTweetId` to a string on the `TWITTER` target. Preserve the ID as a string even when the value is numeric. Omit it for an independent post. `replyRestriction` separately controls who can reply.

## CLI and MCP

Both use the shared `applyTwitterPostOptions` helper in `@delulu/client`, so
the options and their errors are the same:

| Option | CLI | MCP (`create_post`, `update_post`) |
| --- | --- | --- |
| Reply to a post | `--reply-to <url-or-id>` | `x.replyToPost` |
| Remove a saved parent | `--clear-reply-to` when editing | `x.replyToPost: null` |
| Quote a post | `--quote <url-or-id>` | `x.quotePost` |
| Who can reply | `--replies everyone\|following\|mentioned\|verified\|subscribers` | `x.replyRestriction` |
| Native Article | `--article <title>` | `x.articleTitle` |

The options apply only to X targets; other platforms in the same post are
unchanged, and the request is rejected when no X account is selected. An
Article title switches the target to an Article and clears any quote and reply
limit, as the composer does. MCP `update_post` keeps each target's saved
settings and merges `x` changes onto them.

## Quote posts

Use a numeric post ID or an HTTPS post URL from `x.com` or `twitter.com`.
IDs remain strings to preserve precision. Only the first segment quotes the
original post; subsequent thread segments reply to the preceding segment.
Reply restrictions apply to each created segment.

## Native Articles

Select **Article**, enter a title in the heading field above the body, and write
the body in the editor. Use **Add cover** above the title for the optional cover
image. Switching an existing thread to Article folds its
segments into one body, separated by blank lines, and clears any quote and reply
restriction.
The initial integration preserves paragraph text and accepts one optional image
as the cover. Rich-text formatting and embedded posts are not yet supported.
Articles cannot be combined with quotes, threads or reply restrictions.
Incomplete Article drafts can be saved; scheduling/publishing requires a title
and body. Provider access still depends on the connected X account and API app.

The worker validates the full Article body separately from the 280-character
post limit. It stores the draft ID with the post, connection and X profile. If
the worker stops before marking the draft for publication, a replacement can
publish that same draft. Once dispatch starts, an uncertain result requires
checking the X account. A confirmed post ID completes delivery without another
publish call. Older drafts without ownership information cannot resume
automatically after the worker lease expires.

## Verification

- Core tests cover quote URL validation, ID precision and settings contracts.
- Client tests verify composer payload settings survive encoding and cover the
  shared CLI/MCP option rules.
- CLI tests cover flag parsing and that X settings reach only X targets before
  any upload. MCP tests call `create_post` through an in-memory MCP client and
  check `update_post` keeps saved settings; both use a fake API, not a server.
- Connections tests cover first-segment quotes, reply settings, Article covers,
  draft recovery, invalid combinations and uncertain-write handling.
- Postgres services tests cover settings round trips, incomplete drafts and
  publish validation.
- Browser tests use the actual composer with fixtures, on desktop and mobile
  dark mode, covering inline quotes, reply audience, thread-to-Article folding
  and touch targets. They do not prove real OAuth or X publishing.

Provider references: [Create Posts](https://docs.x.com/x-api/posts/create-post)
and [Articles](https://docs.x.com/x-api/articles/introduction).

## Recovery after a disconnect

The publishing worker checks the selected X account before each public post
and before publishing an Article draft. Disconnecting cannot cancel a request
that X has already received. If a response was lost, check the X profile
before retrying. A confirmed thread segment keeps its original ID so a safe
retry can continue with the next reply.
