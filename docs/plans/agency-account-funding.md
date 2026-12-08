# Agency account funding

Implementation in progress. An agency financial owner purchases the existing
Vibe team plan using its configured currency and billing interval. Purchased
capacity belongs to the agency billing account; a staff member's personal plan,
contact email, brand administration and customer access do not supply funding.
The current supported catalog allows three customer workspaces and ten members.
No new price or unlimited agency capacity is introduced.

Financial records use billing_account_id. Legacy personal writers resolve the
corresponding personal account and retain their existing public interfaces.
Checkout intents record immutable account, product, interval, currency and
purpose before any provider request. A durable operation claim allows only one external attempt. Provider writes disable SDK automatic retries; unknown responses retain the claim and require confirmed outcome, regardless of session expiry. A verified matching subscription event resolves only its checkout incident. Explicit provider customers are created
per account; returned identities already owned by another account block checkout
and are recorded for reconciliation. A return URL cannot activate access.

Verified provider events bind to the recorded intent, subscription and customer.
Ambiguous, conflicting, unsupported-product or late payments are durably recorded
for financial resolution. Contact-email matching does not assign money to an
account. Provider replay is idempotent, and older subscription events cannot
roll account state backward.

Cancellation affects the current provider subscription generation. During data
deletion, new setup and purchases are blocked. After completed deletion, an
explicit fresh-start purchase acknowledges that old content cannot be restored.
The new intent records the completed deletion generation. Old-intent payments
remain reconciliation cases and cannot activate or restore old data. Unknown
provider operations retain their claims until their outcome is resolved.

The product accounting and cancellation tracks consume the shared account
resolver. Funded hosted access requires their integrated quota, worker,
retention and recovery checks; payment activation alone is not the release gate.

## Acceptance matrix

| Boundary | Required evidence |
| --- | --- |
| Upgrade | Personal financial records without workspaces backfill; NULL-reset identity changes cannot move records between accounts |
| Authority | Personal plus two agencies for one staff user; brand/customer administrators lack financial authority; live financial removal takes effect |
| Checkout | Concurrent calls claim one provider attempt; known rejection safely retries; unknown outcome remains held across expiry; saved session resumes after reload; changed command conflicts |
| Provider customer | Shared contact emails create isolated customer IDs; provider-returned cross-account IDs block checkout and portal exposure |
| Webhook | Correct intent activates only its account; wrong intent/account/product/customer, unsigned HTTP input, duplicates and older events cannot widen access |
| Money recovery | Unassigned and post-purge payments remain durable reconciliation records and are acknowledged without granting access |
| Generations | Deleting blocks checkout; deleted requires explicit fresh start; new generation activates new empty contexts and ignores old cancellation history |
| Product accounting | One unit per new content item/site, no charge for revisions/reconnects/retries; concurrent limits, media completion and ambiguous DM outcomes preserve reservations |
| Cancellation | Account-scoped confirmation, provider claims, 60-day recovery, purge races and fresh-start isolation pass real database tests |
| UI | Financial-only account chooser, currency/interval, resume, processing return, errors, manual status refresh, fresh-start acknowledgement and late-response agency switches |

Use disposable Postgres and provider stubs for local evidence. OAuth, provider
payment execution, email delivery and deployment require their own authorized
verification. No live charge or automatic refund is performed here.

## Provider contract sources

Checkout sessions support existing customer IDs, metadata and a 24-hour default
validity. The adapter uses explicit account customer IDs and a stored intent;
single-use sessions are resumed only for the same purchase. See the
[checkout-session guide](https://docs.dodopayments.com/developer-resources/checkout-session).
The provider's maintained integration also documents metadata-first webhook
mapping after checkout session creation stopped returning subscription IDs; see
its [official integration changelog](https://github.com/dodopayments/dodo-woocommerce/blob/main/changelog.txt).
