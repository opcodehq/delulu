# Telegram channel publishing

Use a bot that belongs to the destination. Connect the token in the workspace and add a channel or group by public username or numeric chat ID. A topic also needs a forum supergroup and a thread ID. Delulu checks the returned chat and the bot's identity, then stores the numeric chat ID so a reassigned username cannot redirect a scheduled message.

## Before sending

Delulu checks the token’s bot ID, [chat details](https://core.telegram.org/bots/api#getchat) and [bot membership](https://core.telegram.org/bots/api#getchatmember) before each send or edit. A channel needs an administrator bot with permission to post. Group members need permission to send messages. For restricted accounts the bot must still be a member. Delulu checks permissions for each photo, video or document in an album against the group's defaults or the bot's individual restrictions.

If permission changes or a lookup fails, Delulu stops before sending. Restore access and retry the failed delivery. When Telegram gives a rate limit with a wait of at most 15 minutes, Delulu can schedule another attempt, up to three attempts in total. A disconnect or a superseding retry during verification prevents the old attempt from sending.

## Check the result

A successful album has one distinct message ID per attachment, all in the same media group and destination. When Telegram returns a partial receipt or the response is lost after dispatch, check the destination before resolving the delivery. Repeating an uncertain send can duplicate it.

These checks cover outbound publishing only. They do not confirm live bot eligibility, topic availability or deployment access. Verify those with a separately authorized test chat.
