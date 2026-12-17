# Slack channel publishing

Run `delulu channel connect slack` with credential JSON containing `botToken` on standard input from a trusted secret manager. Use `delulu channel add "$CONNECTION_ID" --file destination.json` with the channel ID as a string in `chatId`. MCP can verify a destination on an existing connection using `add_channel_destination`. Keep credentials out of tool arguments.

Delulu compares the workspace ID and bot ID with the saved installation when adding a destination, sending, editing and sharing uploaded files. If the token changes during destination setup, verify the channel again with the new token.

The worker rechecks the publisher’s workspace access, the connection and the delivery attempt before each private file upload, the final share and each text send or edit. Disconnecting cannot recall a request already sent to Slack.

Use a Slack app installed by a workspace owner. This flow accepts a bot token for an existing installation. Hosted OAuth installation remains separate.

- Grant `chat:write` for sending and updating messages and `channels:read` for verifying public channels. Add `groups:read` for private channels and `files:write` for file delivery.
- Invite the app to each intended channel. In Channel messages, connect the Slack workspace with its bot token and add the ID from channel details. Keep the token private.
- The API accepts `{"botToken":"<secret>"}` at `POST /v1/workspaces/{workspaceId}/channel-connections/slack`. Add the destination with `{"chatId":"<channel ID>"}` at `POST /v1/workspaces/{workspaceId}/channel-connections/{connectionId}/destinations`.
- Schedule or send the saved revision. The delivery checks active membership again. Direct messages, archived channels and silent sends are rejected.

## Receipts and limits

The bot posts under its installed identity. Text messages support up to 4,000 characters and 100 formatting spans. Their receipts preserve the exact Slack timestamp as a string. Choose a confirmed top-level text post as the [Slack thread parent](https://docs.slack.dev/reference/methods/chat.postMessage/). Scheduling and delivery both check the sent revision and its timestamp. Queued posts, file shares and replies cannot start threads. Text edits retain the original timestamp. Link previews on new text posts follow the delivery options.

File submissions are limited to 10 MiB total. The adapter uploads each file privately with a distinct file ID, rechecks channel membership, then shares all files and any accompanying text in a single completion request. If access changes during upload, the files stay unshared. A confirmed file delivery records file IDs. File messages cannot be edited or used as thread parents here. Check the channel before manually resolving a missing receipt. See [delivery recovery](channel-delivery-recovery.md) before retrying.

## Release

Reconcile the migration history and upgrade every delivery worker before enabling Slack. Verify grant revocation, public and private membership changes, edits and file receipts in a designated test workspace before rollout.
