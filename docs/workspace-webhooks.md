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

## Analytics refreshes

Enroll analytics independently with `DELULU_ANALYTICS_WEBHOOK_WORKSPACES`
on producers and executors. Use the same comma-separated ID format and token
as above. Configure `analytics.completed` in Svix and review **every endpoint**
on that workspace's application before enrollment. Restrict subscriptions
to the authorized event types, including endpoints that previously received
all events. Post enrollment alone leaves analytics disabled.

A successful insights request that refreshed at least one report component
and served no stale data queues one version 1 event. Fully cached reads,
operational counts and denied requests are silent. The envelope contains
`id`, `type`, `workspaceId`, `version`, `occurredAt` and `data`. The only data
fields are `connectionId`, `windowDays`, `since` and `until`. The dates use the
reporting time zone and exclude the end date. Retrieve metrics through the
authenticated insights API. Avoid triggering a refresh on every notification.
Concurrent provider fetches can complete independently. Deduplicate retries
by event ID. Set `DELULU_ACCEPT_ANALYTICS=true` on the example receiver
to accept signed analytics events alongside post completions.

The scheduler must acknowledge preparation before the request warms the
cache. If preparation fails, retry the request. Dispatch skips removed
enrollments, deleted workspaces and changed, disconnected or expired
connections. In an authorized test workspace, verify a fresh report followed
by a cached read produces one notification. Check the receiver can handle
both event types before enabling them together.

## Failure handling

A durable job makes up to 12 attempts to submit the same application event ID
and idempotency key. A conflict requires a matching message lookup. The
dispatcher checks the workspace, post and revision at delivery time and skips
deleted workspaces and posts. Confirmed acceptance by Svix means the handoff
succeeded. Check endpoint delivery attempts independently in Svix.

Use the scheduler job ID to look up `evt_<jobId>` in the correct application.
For ambiguous failures investigate the existing message before retrying. A
replay must keep the original application event ID. Workspace members with `webhooks:read` can
inspect accepted events and delivery metadata at
`GET /v1/workspaces/{workspaceId}/webhooks/{eventType}/events` and
`GET .../events/{eventId}/attempts`. Both lists accept a cursor. Attempt
inspection and replay require a retained version 1 payload matching the event
and workspace. Investigate exhausted pre-acceptance handoffs separately.

An admin or owner with `webhooks:write` can submit `{"attemptId":"atmpt_..."}`
to `POST .../events/{eventId}/replay`. The API checks the original failed
attempt, current endpoint URL, subscription and source before requesting a
resend with a stable key per attempt. After the provider lookups, the API
rechecks the bearer credential and workspace access before returning logs or
requesting a resend. This check does not charge a second API request. Revoking
access cannot recall a resend already submitted to the provider.

Avoid editing the endpoint during replay.
The endpoint check and provider resend are separate requests. A later success
does not invalidate an older failure. Check the receiver and the full log first,
and keep receiver deduplication independent of provider key retention.

See the [receiver example](../packages/webhooks/examples/post-completed.mjs)
and [event contract](../apps/docs/content/docs/getting-started/webhooks.mdx).
The local tests cover simulated handoffs and signed loopback requests. Live
delivery, operator replay and production secret rotation still need evidence.
