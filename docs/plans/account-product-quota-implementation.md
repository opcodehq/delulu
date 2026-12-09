# Account product quota implementation

The implementation derives each billing account from recorded workspace ownership. A personal payer parameter is a compatibility assertion, and cannot select another account. Account locks precede subscription, workspace and product locks. New authored posts and articles consume one monthly item; revisions, retries and remote updates do not consume another item. Active destination capacity includes social and CMS connections. Reconnects preserve identity and admission checks apply only when active capacity increases.

## Acceptance matrix

| Behavior | Required checks |
| --- | --- |
| Isolation | One staff user, personal account and two agencies; independent balances; account-scoped retry keys; foreign payer/workspace/changed payload rejected; customer errors do not disclose pooled usage or personal checkout links. |
| Admission | Concurrent final-slot post/connection/media admissions have one actual winner; losing transactions leave no business rows or reservations; personal pre-checkout FREE destination allowance remains bounded. |
| Content identity | Original submission intent and payload bound to immutable creation fingerprint; identical retries return the original item and charge once; altered retries conflict before enqueue. |
| Periods | Provider period boundaries and calendar DM boundaries remain distinct; millisecond transport precision is normalized; old held attempts cannot debit a later period; non-held expiry frees pending capacity. |
| Provider uncertainty | Stale DM claims become ambiguous and are never resent; unknown delivery retains consumed capacity; known unsent failures release their hold; receipt persistence retries do not duplicate delivery or usage. |
| Storage | Uploads reserve declared capacity; complete locks/rechecks before committing; immutable final objects use server-side sealing; unknown writes keep their hold; confirmed object deletion releases storage once; historical deletion accounting is preserved. |
| Runtime | Funded account checks precede new worker claims; stored successful outcomes can finalize after suspension; account reconciliation includes CMS/articles/files and protects uncertain reservations. |

## Compatibility policies

Existing personal and agency soft-delete and reconciliation policy is retained: a live authored item consumes capacity once, and deleting/reconciling it may refund that period’s capacity. This is not an irreversible historical consumption metric. Provider-confirmed renewal or a new subscription generation resets period counters separately. Storage accounting for media already soft-deleted before this migration is grandfathered using the old deletion timestamp; that timestamp is not proof of physical object removal. Newly deleted media retains its charge until object removal is confirmed.

Provider publishing, live OAuth and real storage/billing side effects are outside local verification. Test fixtures exercise provider boundaries without contacting providers.

## Local acceptance evidence

The disposable `account_quotas` database applied all 40 migrations. The services
integration suite passed 125 cases, including account isolation/admission, ten
upload/storage failure cases, seven DM cases, and hosted article/CMS quota cases.
Worker integration passed 15 cases, including funded agency admission, stopped
agency denial and saved-receipt finalization after access ends. API integration
passed 47 cases; its five share-link cases then passed after their seed gained a
real paid subscription. The complete API suite must still be rerun together
against the integrated funding/lifecycle candidate.

All 38 workspace typecheck tasks passed. The composer upload acceptance passed
on desktop and mobile: declared Blob length, signed single-write headers and
completion were observed through the actual resource layer. Focused changed-file
Biome checks and migration sequence validation passed.

Hosted article publishing remains disabled by default and can be explicitly
opted into after the integrated account and lifecycle acceptance. Agency compute
and its budget ledger remain gated. No provider OAuth, remote publishing, live
storage or billing side effects were run. Transport tests and the Worker-runtime
fixture prove the local protocol, while live storage CORS/configuration remains
an opt-in deployment acceptance check.
