# Workspace completion webhooks

The social publishing worker can prepare a version 1 `post.completed` event
within the transaction that records the final target. It uses the existing
scheduler and commit witness. A scheduler prepare failure rolls the transaction
back. Recovery can finalize a saved publication receipt without another
provider request. The scheduler performs the external handoff after commit.

## Operator enrollment

Delivery defaults to off. Obtain authorization for the external data transfer
and the deployment before enabling a workspace. Deploy support for the new job
type to every scheduler and executor before enrolling any workspace.

1. In the approved Svix environment, configure the event type `post.completed`.
   Create one application per workspace with its exact workspace ID as the UID.
   Configure its HTTPS endpoint and event subscription. Check the endpoint
   owner and workspace together. Keep signing secrets separate per endpoint.
2. Set the secret `DELULU_WEBHOOK_SVIX_TOKEN` on the executing API environment.
   Use a dedicated sending token. The legacy organization portal is separate.
3. Set `DELULU_WEBHOOK_WORKSPACES` on producers and executors to the exact
   comma-separated workspace IDs. There is no wildcard. A missing token for an
   enrolled workspace causes handoff attempts to fail. Removing the ID drops
   queued events at dispatch. Disable the endpoint at Svix to stop deliveries
   already handed off.
4. For an authorized test workspace, exercise a partial publication and inspect
   the signed receipt. Prove retry with a 500, a timeout and recovery. Check the
   workspace's delivery log and replay one message. Verify that the receiver
   stores one record. Rotate the endpoint secret and confirm that verification
   with the retired secret fails after the transition.

## Failure handling

A durable job makes up to 12 attempts to submit the same application event ID
and idempotency key. A conflict requires a matching message lookup. The
dispatcher checks the workspace, post and revision at delivery time and skips
deleted workspaces and posts. Confirmed acceptance by Svix means the handoff
succeeded. Check endpoint delivery attempts independently in Svix.

Use the scheduler job ID to look up `evt_<jobId>` in the correct application.
For ambiguous failures investigate the existing message before retrying. A
replay must keep the original application event ID. There is currently no
self-service Delulu portal or automatic recovery for exhausted handoffs.

See the [receiver example](../packages/webhooks/examples/post-completed.mjs)
and [event contract](../apps/docs/content/docs/getting-started/webhooks.mdx).
The local tests cover simulated handoffs and signed loopback requests. Live
delivery, operator replay and production secret rotation still need evidence.
