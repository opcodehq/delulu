---
name: manage-social-publishing
description: Set up and operate Delulu Social through its agent-first CLI or hosted MCP tools. Use for account authorization, workspace selection, social account connection or removal, paid onboarding, usage checks, media upload or import, drafting, multi-account publishing, Instagram Trial Reels, X quote posts and Articles, scheduling, listing or inspecting posts, editing, deleting, retrying failed targets, review workflows, publishing results, and Instagram DM automations.
---

# Manage Social Publishing

Prefer hosted MCP tools when they are available. Otherwise use the `delulu`
CLI. Never print, paste, log, or manually copy access or refresh tokens.

## Bootstrap the CLI

When hosted MCP tools are unavailable and `delulu` is not on `PATH`:

1. Check `node --version`. The CLI requires Node.js 20 or newer. If the runtime
   is missing or older, explain the requirement and help the user install or
   select a compatible Node.js version before continuing.
2. Run `npm install --global delulu-cli`, then verify `delulu --version`.
   Do not use `sudo`. If global installation is blocked by permissions, report
   the error and ask the user how they prefer to manage their Node.js tools.
3. Continue setup from `delulu`; do not ask the user to repeat their original
   setup request.

## Choose the surface

- Use MCP for remote URL media and basic setup, account, post, subscription,
  and usage operations.
- Use the CLI for local files, account disconnection, per-target retries, review
  actions, Instagram DM automations, or a complete single-command publishing
  flow.
- Run `delulu help <command>` when syntax or fields are uncertain. Do not guess
  removed commands or unsupported flags.

## Establish context

1. Start with a read: run `delulu`, or call `get_setup_status` and
   `list_workspaces` when needed.
2. Resolve the workspace before any mutation. For CLI use, run
   `delulu workspace`; change it with `delulu workspace use <selector>` and
   complete the new approval ceremony. For MCP, pass `workspaceId` whenever
   more than one workspace is possible.
3. Inspect live role, onboarding, connected accounts, subscription, quota,
   pending reviews, and failures. Treat returned state as authoritative.
4. Ask only for missing choices that materially affect the action: workspace,
   target accounts, content, media, intent, schedule/timezone, privacy, or
   billing selection.

## Channel publishing

Use `channel destinations` or `list_channel_destinations` to discover existing connections and verified destinations. Account reads and changes require their respective account scopes. Keep bot tokens and webhook URLs out of conversations. Direct operators to the secure connection form or the CLI credential input on standard input.

- Use `channel list` or `list_channel_messages` with the returned cursor for older drafts, then `channel get <id>` or `get_channel_message` for the current version and per-destination receipts.
- Use `channel create --file draft.json` or `create_channel_message` to save locally. Use `channel save <id> --file revision.json` or `save_channel_message` with the expected version to make a new revision.
- Confirm the exact revision, destinations, options and time before `channel send <id> --file selection.json` or `send_channel_message`. Omission of `scheduledAt` requests immediate delivery. `channel edit` or `edit_channel_message` changes confirmed remote messages.
- Preserve the same request and key across a lost response. Check each receipt before any retry. Use `cancel_channel_delivery` for queued work and `retry_channel_delivery` for confirmed failures. Use `resolve_channel_delivery` only after a human checks the selected revision at the destination. Leave ambiguous outcomes unresolved.

## CMS articles

Use `delulu article sites` or `list_cms_connections` to check the destination and its permissions.
For Shopify, Wix or Webflow setup use `article choices <connection-id>` or `list_cms_destination_choices` with `accounts:write`. For Webflow, repeat with `--collection-id` or `collectionId` to inspect fields.
With authorization for the exact destination, use `article configure <connection-id> --file destination.json` or `configure_cms_destination` with `connectionId` and `destination`. Select Shopify `blogId` and `authorName`, Wix `memberId`, or Webflow `collectionId` and `bodyField` with optional `summaryField` and `imageField`. Include the lowercase `provider` in the destination. Verify readiness before scheduling.
Use `article list` or `list_articles` with the returned cursor for older drafts.
Read `article get <id>` or `get_article` before changing a revision or checking delivery.

- `article create --file draft.json` and `create_article` require content and an idempotency key.
- `article save <id> --file edit.json` and `save_article` take content and the saved draft version as `expectedVersion`. A conflict requires a fresh read.
- Only with authorization for the exact site, revision, visibility and time, use `article publish <id> --file command.json` or `publish_article`. Pass `expectedVersion`, `connectionId`, `operation` (create or update), provider `options`, `idempotencyKey` and optional `scheduledAt` with a time zone. Omission sends immediately. Keep the same key and payload after a lost response.
- Inspect receipts before another action. Use `article cancel` for queued work or `article retry` for confirmed failures, each with article and publication IDs. For unknown outcomes verify the existing post using `article reconcile <id> <publication-id> <remote-id>`. The MCP equivalents are `cancel_article_publication`, `retry_article_publication` and `reconcile_article_publication`. Never replace an uncertain send with another create.

## Authorize and complete setup

1. For MCP, call a tool and follow the host OAuth flow if requested. For CLI,
   run `delulu login`, surface the verification URL and code, and wait for the
   user to approve access.
2. List accounts with `delulu accounts` or `list_accounts` before connecting a
   duplicate. Connect with `delulu connect <platform>` or `connect_account`,
   surface the authorization URL, and inspect account/setup status after the
   callback. Some platforms require a second account-selection step.
3. When payment is outstanding, collect plan (`ECHO` or `VIBE`), interval
   (`MONTHLY` or `YEARLY`), and currency (`USD` or `INR`). Run
   `delulu subscribe` or call `create_checkout`, surface the checkout URL, and
   wait for confirmation.
4. Re-run the setup read. Do not claim onboarding is complete until it returns
   `onboardingComplete: true` after both a social connection and confirmed
   payment.

## Prepare content

- Preserve the user's wording and links unless asked to rewrite them. Never
  invent endorsements, claims, tags, mentions, or media rights.
- Use exactly one CLI content source: positional caption, `--file`, or stdin.
  Prefer `--file` or stdin for long or shell-sensitive text.
- Resolve targets with `delulu accounts`. Prefer the canonical
  `platform:connection-id` selector. Raw IDs, a unique platform or username,
  and `platform@username` are aliases; if ambiguous, present the canonical
  choices instead of guessing.
- Upload local paths or public HTTPS URLs inline with `--media`, or prepare
  reusable media with `delulu upload`. With MCP, call `import_media` first and
  wait for a completed workspace media ID before `create_post`.
- Supply alt text when the user provides it or when it can be stated
  objectively from the media. Do not infer sensitive attributes.
- Use multiple MCP content segments for supported thread-style posts. Use the
  web editor for complex multi-segment edits that the CLI rejects.
- Treat platform validation errors as instructions to revise the request. Do
  not silently drop targets, media, or content to force success.

## Create a draft, schedule, or publish

Prefer the CLI's atomic flow:

```sh
delulu post "Caption" --to linkedin:connection_123 --media video.mp4 --draft
delulu post "Caption" --to linkedin:connection_123 --at "2026-07-18T10:00:00Z"
delulu post "Caption" --to linkedin:connection_123 --to x:connection_456 --now
delulu post --to instagram:connection_789 --media story.jpg --story --draft
delulu post "Caption" --to instagram:connection_789 --media video.mp4 --trial-reel --now
delulu post "Take" --to x:connection_456 --quote https://x.com/user/status/123 --replies following --draft
delulu post --file article.md --to x:connection_456 --article "Title" --media cover.png --draft
```

- Default to a draft only when the user has not requested a delivery intent.
  Do not turn a request to draft or schedule into an immediate publication.
- Before `--now`, verify the final content, targets, media, and privacy from the
  user's request. If immediate public delivery was not explicit, stop at a
  draft and ask before publishing.
- Use an absolute schedule timestamp. Confirm the timezone when it is not clear
  from the request or established context, and restate the resolved local time
  and timezone in the result.
- For a Story, use `--story` with an Instagram business account and one image or video. Omit caption, alt text and Reel options. This publishes only to Stories.
- For an Instagram Trial Reel, provide exactly one video and add `--trial-reel`.
  Manual graduation is the default; add
  `--graduation-strategy performance` only when the user wants Instagram to
  share the reel based on its performance. Trial Reel settings apply only to
  selected Instagram targets in a multi-account post.
- For X, `--quote <url-or-id>` makes the first post quote another post and
  `--replies everyone|following|mentioned` limits replies. `--article <title>`
  publishes a native X Article instead: the content is the body, one optional
  image is the cover, and quotes or reply limits are rejected. With MCP, pass
  the same options as `x: { quotePost, replyRestriction, articleTitle }` on
  `create_post` or `update_post`. X options apply only to X targets and are
  rejected when no X account is selected. Articles need X Articles access on
  the connected account.
- With MCP, call `create_post` exactly once using explicit `draft`, `schedule`,
  or `publish_now` intent. Do not call `publish_post_now` after creating with
  `publish_now`; reserve it for an existing prepared post.
- Respect role behavior. An editor may receive `pending_review`; report it and
  never bypass or misrepresent review state.

## Operate the lifecycle

- List and inspect: use `delulu posts [--status ...]`, `delulu show <post-id>`,
  `list_posts`, or `get_post`. Pass `nextCursor` to `list_posts` as `cursor`
  until null. Keep the workspace and status filter unchanged.
- For a pending review, use `preview_post_review` with the saved
  `expectedRevisionId` and both `posts:read` and `reviews:read`. If the
  revision changed, inspect the new selection before any decision.
- Edit: use `delulu edit <post-id>` for drafts or scheduled posts, or
  `update_post` with only intended changes. Supplied CLI targets or media
  replace existing values, so inspect the post first.
- Publish an existing draft: use `delulu publish <post-id> --now` or
  `publish_post_now` only after the user has authorized immediate delivery.
- Use `delulu reviews` and `delulu review <post-id> --preview` to inspect the
  selected revision. Review login modes are `--reviews-only read` and
  `--reviews-only decide`. Show the user the destinations, content and timing.
  For an explicit decision, use `--approve` or `--reject <reason>` with
  `--revision <inspected-id>`. On a mismatch, review again. Use `--missed-now`
  or `--missed-at <timestamp>` only with explicit instructions for overdue
  targets. Use `--comment <text>`, `--submit` or `--withdraw` as separate actions.
- Delete or disconnect: inspect the exact resource first. Add required `--yes`
  only when the user explicitly authorized that deletion or disconnection.
- Usage: use `delulu usage`, `get_usage`, or `get_subscription`; distinguish
  pooled workspace usage from plan limits.

## Manage Instagram DM automations

1. Resolve the Instagram account with `delulu accounts`. Read existing
   definitions with `delulu automations` and
   `delulu automation show <automation-id>` before changing or deleting one.
2. To target specific media, run
   `delulu automation posts --account <selector>`. Paginate with the returned
   cursor and `--after`; add `--stories` when selecting Story IDs. This command
   lists media rather than opening an interactive picker, so pass chosen IDs to
   repeated `--post` flags. For a scheduled Delulu post, pass
   `pending:<post-id>`.
3. Create the common comment-to-DM flow with
   `delulu automation create --account <selector> --name <name> --post <id>
   --keyword <text> --message <text>`. Repeat `--post` for multiple targets or
   use the mutually exclusive `--all-posts` option for current and future
   media. Repeat `--comment-reply <text>` for multiple public reply options.
4. Add `--stories` for a Story Reply trigger. Do not add public comment replies
   to Story Reply automations. Mention triggers are unavailable.
5. Common flags create one trigger followed by one DM step. Use
   `--file <path>` or `--file -` for a validated advanced graph containing
   conditions, buttons, or multiple steps. Do not combine `--file` with common
   flags.
6. Update with `delulu automation update <automation-id>`, or use
   `enable`/`disable` for status-only changes. Common update flags preserve
   omitted fields but cannot clear optional fields or change trigger type; use
   a validated JSON patch for those cases.
7. Preserve the operation journal and idempotency key on retries. Inspect the
   returned definition before claiming the automation is active. Run
   `delulu automation delete <automation-id> --yes` only after the user
   explicitly authorizes permanent deletion.

## Handle retries and results

- The CLI journals a stable operation key. Re-run an identical command for a
  retry; use `--new` only when the user explicitly wants a distinct duplicate
  operation.
- Preserve the same idempotency key for network retries. Retry automatically
  only when the error says `retryable: true`; otherwise follow the returned
  remediation or ask the user when content or account changes are required.
- If publication is still `publishing`, poll the original post. Do not update,
  reschedule, or recreate it while it is in progress.
- For `partially_failed` or `failed`, inspect every target. Run
  `delulu retry <post-id>` or `--target <target-id>` only for failed targets;
  never repeat successful targets.
- Treat CLI exit code, machine `status`, post state, and target states as
  authoritative. Exit code `8` means partial target failure; `9` means accepted
  but not terminal before timeout, not necessarily failed.
- Claim delivery only when the post and relevant targets are published.
  Otherwise report the exact state, successful and failed targets, retryability,
  platform URLs when returned, and the safest next action.
- Piped CLI output defaults to TOON. Use `--json` when strict JSON is required
  and `--full` only when truncated documented fields are needed.
