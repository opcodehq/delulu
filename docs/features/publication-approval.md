# Reviewing scheduled posts

Use the workspace's `reviews:read` and `reviews:write` scopes with a member who can perform the requested action. Scope alone does not grant approval rights.

## Submit a revision

Save work in progress with `intent` set to `draft`. To submit a complete publication, write the post with `submitForReview` set to `true` and choose one delivery mode.

- For `schedule`, set an absolute `scheduledAt` on every target.
- For `publish_now`, set every `scheduledAt` to `null`. Approval makes these targets due immediately.

An editor author can also submit an existing selected draft with `{"action":"submit"}` at `POST /v1/workspaces/{workspaceId}/reviews/posts/{postId}`. This action requires dated targets. If the draft has changed since selection, explicitly replace the selected revision through the post write first. The service validates the selected content again. Submitting an active or already approved schedule returns a conflict.

## Approve the snapshot you inspected

Read the review at `GET /v1/workspaces/{workspaceId}/reviews/posts/{postId}`. Match its `revisionId` to the post's `selectedRevisionId`. Match each target’s `groupId` to an `id` in `selectedGroups` and show the account alongside its caption. The two arrays can have different ordering and lengths. If a target has no matching content, reload the selection before approving. A newer draft can exist alongside that selection. Send the inspected revision as `expectedRevisionId` when approving or rejecting.

For X, check the original post linked from a reply or quote, the reply audience, and any poll or article details. These belong to the selected revision even when a newer draft exists.

When submitting an existing draft or approving a review, the service checks the active destinations against the selected revision. A missing destination or changed account, content group, setting or scheduled time returns a conflict before delivery is queued. Reload the post and review. If the change was intentional, replace the selection and submit it for review again.

If a scheduled time passes, approval without a decision returns a conflict. Review the times again. To move only overdue targets, send a future UTC timestamp to the same review endpoint.

```json
{
  "action": "approve",
  "expectedRevisionId": "post_revision_000000000002",
  "missedSlot": "reschedule",
  "scheduledAt": "2099-05-07T11:45:00.000Z"
}
```

Use `"missedSlot": "publish_now"` only when the reviewer explicitly authorizes immediate delivery of overdue targets. Future targets retain their original times. Resolve missed slots individually because bulk approval has no timing decision.

Before dispatch, the worker compares the account, content group and settings with the selected delivery plan. If they differ, inspect the failure and submit a corrected revision. Automatic retries are disabled for this mismatch. The worker respects the current due time so an approved change to a missed slot can take effect.

If approval conflicts, fetch the current selection and show it again. Never automatically approve a replacement. After approval, track the selected targets until they have a provider receipt or a failure. See the [installed SDK example](../../packages/sdk/test/reviewed-post.mjs) for a complete local workflow.
