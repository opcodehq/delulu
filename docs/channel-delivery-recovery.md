# Channel delivery recovery

Review each destination separately. A queued delivery can be cancelled until its worker starts. Saving a newer draft leaves the queued revision unchanged.

## When a send or edit has an unknown outcome

1. In **Channel messages**, use **Older messages** to reach drafts beyond the first 100. Under the affected destination, read **Selected revision** to see the original text, formatting, reply reference and ordered attachment IDs. The editor may show a newer draft. Open the destination using the same workspace, channel and topic. Compare the message with the selected revision, including every attachment. For an edit, check the original message ID.
2. Leave the outcome unresolved while the provider may still be processing it. A delayed response can still confirm that attempt. Marking an in-flight send as unsent and retrying can create a duplicate.
3. If delivery is confirmed, record the matching message ID in that delivery’s own input. If the operation definitely failed, mark it as not sent before retrying. An unresolved edit blocks further edits to that same send.
4. If a newer revision already reached the destination, make a fresh edit from the current draft. The service refuses retries that would replace a confirmed revision with the same or older content.

Manual retries run under the administrator who requests the retry. The worker checks that administrator’s access again before sending. The original creator remains recorded.

A Telegram album needs one distinct message ID per attachment in the same media group and chat. Delulu checks the selected topic when present. A partial receipt requires manual review. For a confirmed album, use the first message ID when recording the result. See the [Telegram Bot API](https://core.telegram.org/bots/api#sendmediagroup).

## Worker rollout

Upgrade all channel delivery workers before allowing retries. The attempt counter increases across manual retries. Only the owning attempt can complete or reschedule a delivery. A definite rate limit can automatically requeue a send within the first three attempts. A manual retry does not reset that allowance. This change uses existing columns and leaves migration history unchanged.
