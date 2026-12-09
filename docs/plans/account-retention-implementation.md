# Account cancellation, recovery and communications

This slice applies cancellation, the existing 60-day recovery policy, activity
and notices to recorded billing accounts. Personal billing remains available
through compatibility adapters. Agency administration requires explicit financial
authority and never inherits a staff member's personal payer.

## Acceptance matrix

| Boundary | Acceptance |
| --- | --- |
| Account isolation | One person has personal and two agency accounts. Cancelling, stopping, purging or suppressing messages for one cannot affect the others. |
| Authority | Agency presentation or customer owner roles alone cannot cancel or inspect financial summaries; removed financial administrators are denied. |
| Provider operations | Account/request locks claim a durable operation, then release before network work. Concurrent offer, schedule, undo and abandon cannot conflict. Unknown provider outcomes remain blocked without expiring into blind retries. |
| Retention | Existing 60 days and 30/7-day reminders remain. Recovery before purge cancels deletion. Once purge begins, the app never claims that removed data can be restored. |
| Stored objects | Media, workspace file versions and snapshot backup objects are removed before their owning workspace rows. Partial object failures retry without touching another account. |
| Credentials | Deleting one workspace removes its bound credentials. Unbound and other-account credentials remain subject to live membership. |
| Messages | Customer notices include only their authorized workspace data. Financial summaries use financial membership. Asynchronous delivery rechecks the recorded audience. |
| Verification | Local provider mocks, disposable Postgres races, affected unit/type/lint/boundary checks and real-component browser fixtures. No live charges, email, publishing or production deletion. |

Lock order is account, cancellation request, then workspace/product parents and
their children. Provider calls do not hold the account lock. Funding and retention
share this order; verified provider money received after a purge claim is recorded
for financial reconciliation rather than silently restoring deleted data.

Deletion runs in batches of three objects. A 20-second loop budget and a
10-second combined object timeout allow continuation after roughly 30 seconds
plus SQL work. Storage calls run outside SQL transactions. Confirmed cleanup
then locks account, request and workspace again before removing metadata. Modern
uploads retire both opaque staging and final identities as zero-byte fences;
those fences remain to prevent late conditional writes recreating payloads.

After terminal deletion, a new empty setup is allowed. Historical deletion
requests never purge that new generation. Pending product reservations and file
cleanup prevent an ownership transfer, preserving original financial provenance.
Legacy personal financial controls now require an unrestricted first-party
session, including when a delegated read credential belongs to the payer.

## Local evidence and limits

- Fresh disposable schema: 42 forward-only migrations. Focused Postgres: 21
  cases covering account isolation, revoked authority, concurrent billing
  actions, old unknown claims, storage fences/retry, an actual purge/transfer
  race, original quota holds, article publication uncertainty, scoped activity
  and delivery-time audience checks. Actual HTTP: two scenarios cover agency
  cancellation/recovery and delegated personal credential rejection.
- Full services Postgres before the final additive delivery migration: 119
  passing cases. Full API: 51 passing and one old media-upload failure pending
  the separately owned guarded-upload consumer integration. The integrated
  candidate must rerun that suite after the consumer change.
- New component browser acceptance: 12 desktop/mobile dark cases pass. The
  surrounding browser run passed 136 cases with eight existing intentional
  mobile skips; its four new failures were reproduced and fixed, then all 12
  new cases reran green. These fixtures do not prove production authentication.
- Services and API unit suites pass, including actual SDK transport failure
  classification and single-write assertions. Affected types, non-mutating
  Biome, migration lint and connection/icon boundaries pass.

Durable Objects remain the queue, alarm and single-flight authority. Delivery
attempt/outcome columns record external business facts, never queue leases.
Providers without a documented deduplication guarantee retain unknown sends for
reconciliation instead of blindly resending; a correlation header alone does
not provide deduplication. No operator reconciliation UI is added here.

Notices use approved account brand display/support context and the configured
platform sender. Custom DNS, authentication branding, native sender domains,
remote computer destruction and live provider acceptance remain separate work.
All checks used local stubs or disposable data; no charges, email, publishing,
deployment or production deletion were performed.
