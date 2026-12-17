# Channel delivery recovery

Review each destination separately. A queued delivery can be cancelled until its worker starts. Saving a newer draft leaves the queued revision unchanged.

For confirmed sends and edits, **Delivery history** lists the saved **Provider IDs** in order. Copy the entire ID, including trailing zeros in Slack timestamps. Slack file shares can list file IDs. Use the parent message timestamp for a Slack thread reply.

## When a send or edit has an unknown outcome

1. In **Channel messages**, use **Older messages** to reach drafts beyond the first 100. Under the affected destination, read **Selected revision** to see the original text, formatting, reply reference and ordered attachment IDs. The editor may show a newer draft. Open the destination using the same workspace, channel and topic. Compare the message with the selected revision, including every attachment. For an edit, check the original message ID.
2. Leave the outcome unresolved while the provider may still be processing it. A delayed response can still confirm that attempt. Marking an in-flight send as unsent and retrying can create a duplicate.
3. If delivery is confirmed, record the matching message ID in that delivery’s own input. If the operation definitely failed, mark it as not sent before retrying. An unresolved edit blocks further edits to that same send.
4. If a newer revision already reached the destination, make a fresh edit from the current draft. The service refuses retries that would replace a confirmed revision with the same or older content.

Manual retries run under the administrator who requests the retry. The worker checks that administrator’s access again before sending. The original creator remains recorded.

A Telegram album needs one distinct message ID per attachment in the same media group and chat. Delulu checks the selected topic when present. A partial receipt requires manual review. For a confirmed album, use the first message ID when recording the result. See the [Telegram Bot API](https://core.telegram.org/bots/api#sendmediagroup).

## Worker rollout

Upgrade all channel delivery workers before allowing retries. The attempt counter increases across manual retries. Only the owning attempt can complete or reschedule a delivery. A definite rate limit can automatically requeue a send within the first three attempts. A manual retry does not reset that allowance. This change uses existing columns and leaves migration history unchanged.

## CLI and MCP

Run `delulu --json channel destinations` to see verified destinations. Connect Telegram using `delulu channel connect telegram` with a JSON object containing `botToken` on standard input from a trusted secret manager. Keep credentials out of chat, command arguments and transcripts. To verify a destination, run `delulu channel add "$CONNECTION_ID" --file destination.json` with `chatId` and an optional numeric `threadId`.

Create a local draft with a unique request key. The following command does not deliver it.

```sh
delulu --json channel create --file - <<'JSON'
{"content":{"text":"Release notes","format":"plain_text","media":[]},"idempotencyKey":"release-draft-001"}
JSON
```

Read the result with `delulu --json channel get "$MESSAGE_ID"`. After approval, supply the saved draft version, verified destination IDs, options and a separate send key to `delulu --json channel send "$MESSAGE_ID" --file selection.json`. For example, replace the destination and time in this selection before use.

```json
{
  "expectedVersion": 1,
  "destinationIds": ["verified-destination-id"],
  "options": {"silent": true},
  "scheduledAt": "2030-05-01T12:00:00Z",
  "idempotencyKey": "release-send-001"
}
```

A missing schedule queues immediate delivery. Use the identical selection after a lost response, even after the scheduled time. Retrieve each receipt and verify the destination before resolving an unknown outcome. For a confirmed send, `delulu channel resolve "$MESSAGE_ID" "$DELIVERY_ID" --file outcome.json` takes `{"outcome":"sent","remoteMessageId":"123"}`. Use `{"outcome":"not_sent"}` only when certain nothing was sent. A retry is a separate operation.

MCP exposes the [channel tools](../skills/manage-social-publishing/SKILL.md#channel-publishing) for existing connections. Keep credential setup and disconnection in the CLI or dashboard.
