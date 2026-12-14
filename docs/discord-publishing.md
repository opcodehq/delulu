# Publishing to a Discord channel

Run `delulu channel connect discord` with credential JSON containing `webhookUrl` on standard input from a trusted secret manager. Use `delulu channel add "$CONNECTION_ID" --file destination.json` with the channel ID as a string in `chatId`. MCP can verify a destination on an existing connection using `add_channel_destination`. Keep credentials out of tool arguments.

Use an incoming webhook created for the intended server channel. Anyone with the URL can post through it. Keep it out of tickets and logs. Rotate it in Discord if disclosed.

1. In Channel messages, connect the webhook using a workspace account with account management access.
2. Enable Developer Mode in Discord and copy the channel ID. Add that ID as the destination. The service checks both the saved webhook ID and its channel before each send or edit. A replacement webhook in the same channel requires a new connection.
3. Save a revision, select the destination and send or schedule it. The delivery records the Discord message ID and link. An edit changes the text and keeps the original attachments.

The same flow is available under `/v1/workspaces/{workspaceId}`. Send `{"webhookUrl":"<secret>"}` to `POST /channel-connections/discord`, then `{"chatId":"<channel ID>"}` to `POST /channel-connections/{id}/destinations`. Use the returned destination ID in the channel message delivery request. Keep snowflakes as strings.

After checking the webhook, the worker rechecks the publisher’s workspace access, the connection and the current delivery attempt before sending or editing. Disconnecting cannot recall a request already sent to Discord.

The adapter disables mention notifications on both sends and edits. It accepts up to 2,000 characters after formatting, with at most ten files totaling 10 MiB. Delivery uses one webhook write with confirmation requested. Sends and edits check [attachment IDs and byte counts](https://docs.discord.com/developers/resources/message#attachment-object) against the selected revision. See [recovery instructions](channel-delivery-recovery.md). A missing or mismatched receipt, timeout or server error requires checking the channel before resolving the delivery. Never retry an unknown send without checking.

This version covers incoming webhooks in ordinary channels. Replies, forum topics, polls, custom embeds, bot installation and announcement crossposting remain outside this adapter. A webhook can move between its last verification and execution. Restrict access to webhook management and avoid moving webhooks while posts are scheduled.

## Rollout

Reconcile the migration journal before applying the proposed provider constraint expansion. Upgrade all delivery workers before connecting a Discord destination. Hosted installations use the existing channel messaging feature switch. Verify with an authorized test channel before enabling customer traffic.
