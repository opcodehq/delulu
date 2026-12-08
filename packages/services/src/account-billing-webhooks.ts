import { makeId, SubscriptionId, TransactionId } from "@delulu/core";
import { AccountBillingWebhookEvent } from "@delulu/core/domain/account-billing-event";
import { BillingStateError } from "@delulu/core/domain/billing";
import { Context, DateTime, Effect, Layer, Option, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { lockProviderTransaction } from "./billing-event-locks";
import { BillingProviderConfig, billingProductId } from "./billing-provider";
import { JobService } from "./jobs";
import { stopBillingAccountWorkspaceWork } from "./subscription-access";
import { accountSubscriptionActive } from "./workspace-billing";

export interface AccountWebhookTarget {
  readonly billingAccountId: string | null;
  readonly checkoutIntentId: string | null;
  readonly claimedOwnerUserId: string | null;
}
export interface ProviderBillingIdentity {
  readonly claimedAccountId: string | null;
  readonly checkoutIntentId: string | null;
  readonly claimedOwnerUserId: string | null;
  readonly providerSubscriptionId: string | null;
  readonly providerCustomerId: string | null;
}
const date = (value: string | null): Date | null | undefined => {
  if (value === null) {
    return null;
  }
  return Option.match(DateTime.make(value), {
    onNone: () => undefined,
    onSome: DateTime.toDateUtc,
  });
};
type AccountEvent = typeof AccountBillingWebhookEvent.Type;
const subscriptionId = (event: AccountEvent): string | null =>
  event._tag === "TransactionChanged"
    ? typeof event.metadata.providerSubscriptionId === "string"
      ? event.metadata.providerSubscriptionId
      : null
    : event.providerSubscriptionId;
const customerId = (event: AccountEvent): string | null =>
  event._tag === "TransactionChanged"
    ? typeof event.metadata.providerCustomerId === "string"
      ? event.metadata.providerCustomerId
      : null
    : event.providerCustomerId;

export class AccountBillingWebhookService extends Context.Service<
  AccountBillingWebhookService,
  {
    /** null means a uniquely identified legacy personal event. */
    readonly resolveTarget: (
      identity: ProviderBillingIdentity
    ) => Effect.Effect<AccountWebhookTarget | null>;
    readonly apply: (event: AccountEvent) => Effect.Effect<
      {
        readonly applied: boolean;
        readonly stale: boolean;
        readonly reconciled: boolean;
      },
      BillingStateError
    >;
  }
>()("@delulu/services/AccountBillingWebhookService") {
  static readonly layer = Layer.effect(
    AccountBillingWebhookService,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const providerConfig = yield* BillingProviderConfig;
      const jobs = yield* JobService;
      const resolveTarget = Effect.fn(
        "AccountBillingWebhookService.resolveTarget"
      )(function* (identity: ProviderBillingIdentity) {
        if (identity.claimedAccountId !== null) {
          return {
            billingAccountId: identity.claimedAccountId,
            checkoutIntentId: identity.checkoutIntentId,
            claimedOwnerUserId: identity.claimedOwnerUserId,
          };
        }
        if (identity.checkoutIntentId !== null) {
          const intents = yield* sql<{
            accountId: string;
          }>`SELECT billing_account_id AS account_id FROM billing_checkout_intents WHERE id = ${identity.checkoutIntentId}`.pipe(
            Effect.orDie
          );
          return {
            billingAccountId: intents[0]?.accountId ?? null,
            checkoutIntentId: identity.checkoutIntentId,
            claimedOwnerUserId: identity.claimedOwnerUserId,
          };
        }
        const bindings = yield* sql<{
          id: string;
          kind: string;
          ownerUserId: string | null;
          checkoutIntentId: string | null;
        }>`SELECT DISTINCT a.id, a.kind, a.owner_user_id, s.checkout_intent_id FROM billing_accounts a
        LEFT JOIN subscriptions s ON s.billing_account_id = a.id
        LEFT JOIN billing_provider_accounts p ON p.billing_account_id = a.id
        WHERE (${identity.providerSubscriptionId}::text IS NOT NULL AND s.provider_subscription_id = ${identity.providerSubscriptionId})
          OR (${identity.providerCustomerId}::text IS NOT NULL AND (p.provider_customer_id = ${identity.providerCustomerId} OR s.provider_customer_id = ${identity.providerCustomerId}))`.pipe(
          Effect.orDie
        );
        if (bindings.length === 1) {
          const bound = bindings[0]!;
          if (
            bound.kind === "agency" ||
            (identity.claimedOwnerUserId !== null &&
              identity.claimedOwnerUserId !== bound.ownerUserId)
          ) {
            return {
              billingAccountId: bound.id,
              checkoutIntentId: bound.checkoutIntentId,
              claimedOwnerUserId: identity.claimedOwnerUserId,
            };
          }
          return null;
        }
        if (bindings.length > 1) {
          return {
            billingAccountId: null,
            checkoutIntentId: null,
            claimedOwnerUserId: identity.claimedOwnerUserId,
          };
        }
        if (identity.claimedOwnerUserId !== null) {
          const users =
            yield* sql`SELECT id FROM users WHERE id = ${identity.claimedOwnerUserId}`.pipe(
              Effect.orDie
            );
          if (users[0]) {
            return null;
          }
          return {
            billingAccountId: null,
            checkoutIntentId: null,
            claimedOwnerUserId: identity.claimedOwnerUserId,
          };
        }
        // A contact email cannot choose between a personal account and agencies.
        return {
          billingAccountId: null,
          checkoutIntentId: null,
          claimedOwnerUserId: null,
        };
      });
      const apply = Effect.fn("AccountBillingWebhookService.apply")(function* (
        input: AccountEvent
      ) {
        const event = yield* Schema.decodeUnknownEffect(
          AccountBillingWebhookEvent
        )(input).pipe(
          Effect.mapError(
            () =>
              new BillingStateError({
                message: "Invalid account billing event",
                reason: "invalid_event",
                retryable: false,
              })
          )
        );
        return yield* sql
          .withTransaction(
            Effect.gen(function* () {
              const accounts = yield* sql<{
                id: string;
                kind: string;
              }>`SELECT id, kind FROM billing_accounts WHERE id = ${event.billingAccountId} FOR UPDATE`;
              const account = accounts[0];
              const claimed =
                yield* sql`INSERT INTO billing_webhook_events (provider_event_id, event_type, payload) VALUES (${event.eventId}, ${event._tag}, ${JSON.stringify(event)}::jsonb) ON CONFLICT (provider_event_id) DO NOTHING RETURNING provider_event_id`;
              if (!claimed[0]) {
                return { applied: false, stale: false, reconciled: false };
              }
              const remoteSubscription = subscriptionId(event);
              const remoteCustomer = customerId(event);
              const reconcile = (reason: string) =>
                Effect.gen(function* () {
                  yield* sql`INSERT INTO billing_payment_reconciliation (provider_event_id, billing_account_id, reason, provider_subscription_id, provider_customer_id, payload)
            VALUES (${event.eventId}, ${account?.id ?? null}, ${reason}, ${remoteSubscription}, ${remoteCustomer}, ${JSON.stringify(event)}::jsonb)
            ON CONFLICT (provider_event_id) DO NOTHING`;
                  return { applied: false, stale: false, reconciled: true };
                });
              if (!account || account.kind !== "agency") {
                return yield* reconcile("unresolved_account_identity");
              }
              if (event.claimedOwnerUserId !== null) {
                return yield* reconcile("conflicting_personal_payer_identity");
              }
              if (remoteSubscription !== null) {
                yield* sql`SELECT pg_advisory_xact_lock(hashtextextended(${JSON.stringify(["billing-provider-subscription", remoteSubscription])}, 0))`;
              }
              if (remoteCustomer !== null) {
                yield* sql`SELECT pg_advisory_xact_lock(hashtextextended(${JSON.stringify(["billing-provider-customer", remoteCustomer])}, 0))`;
              }
              const conflicting =
                yield* sql`SELECT id FROM subscriptions WHERE billing_account_id <> ${account.id}
          AND ((${remoteSubscription}::text IS NOT NULL AND provider_subscription_id = ${remoteSubscription}) OR (${remoteCustomer}::text IS NOT NULL AND provider_customer_id = ${remoteCustomer}))`;
              const providerBinding = yield* sql<{
                billingAccountId: string;
                providerCustomerId: string;
              }>`SELECT billing_account_id, provider_customer_id FROM billing_provider_accounts
          WHERE billing_account_id = ${account.id} OR (${remoteCustomer}::text IS NOT NULL AND provider_customer_id = ${remoteCustomer})`;
              if (
                conflicting[0] ||
                providerBinding.some(
                  (binding) =>
                    binding.billingAccountId !== account.id ||
                    (remoteCustomer !== null &&
                      binding.providerCustomerId !== remoteCustomer)
                )
              ) {
                return yield* reconcile(
                  "provider_identity_belongs_to_another_account"
                );
              }
              const subscriptions = yield* sql<{
                id: string;
                providerSubscriptionId: string | null;
                checkoutIntentId: string | null;
                status: string;
                providerUpdatedAt: Date | null;
              }>`SELECT id, provider_subscription_id, checkout_intent_id, status, provider_updated_at FROM subscriptions WHERE billing_account_id = ${account.id} FOR UPDATE`;
              const current = subscriptions[0];
              const intentId =
                event.checkoutIntentId ??
                (current?.providerSubscriptionId === remoteSubscription
                  ? current?.checkoutIntentId
                  : null);
              const intents = yield* sql<{
                id: string;
                billingAccountId: string;
                plan: "VIBE" | "ECHO";
                billingInterval: string;
                currency: string;
                providerSubscriptionId: string | null;
                purpose: string;
                freshStartCancellationId: string | null;
                freshStartAcknowledgedAt: Date | null;
                createdAt: Date;
              }>`SELECT id, billing_account_id, plan, billing_interval, currency, provider_subscription_id, purpose, fresh_start_cancellation_id, fresh_start_acknowledged_at, created_at FROM billing_checkout_intents WHERE id = ${intentId ?? null} FOR UPDATE`;
              const intent = intents[0];
              if (!intent || intent.billingAccountId !== account.id) {
                return yield* reconcile("checkout_intent_account_mismatch");
              }
              if (
                intent.providerSubscriptionId !== null &&
                remoteSubscription !== null &&
                intent.providerSubscriptionId !== remoteSubscription
              ) {
                return yield* reconcile(
                  "checkout_intent_subscription_mismatch"
                );
              }
              const cancellations = yield* sql<{
                id: string;
                status: string;
                providerSubscriptionId: string;
                dataDeletionAt: Date | null;
                completedAt: Date | null;
              }>`SELECT id, status, provider_subscription_id, data_deletion_at, completed_at FROM cancellation_requests WHERE billing_account_id = ${account.id} ORDER BY completed_at DESC NULLS LAST, created_at DESC`;
              if (
                cancellations.some((request) => request.status === "deleting")
              ) {
                return yield* reconcile(
                  "payment_after_irreversible_purge_claim"
                );
              }
              const purged = cancellations.find(
                (request) => request.status === "deleted"
              );
              if (
                purged &&
                !(
                  intent.purpose === "fresh_start" &&
                  intent.freshStartCancellationId === purged.id &&
                  purged.completedAt !== null &&
                  intent.freshStartAcknowledgedAt !== null &&
                  intent.createdAt.getTime() >= purged.completedAt.getTime() &&
                  intent.freshStartAcknowledgedAt.getTime() >=
                    purged.completedAt.getTime() &&
                  remoteSubscription !== purged.providerSubscriptionId
                )
              ) {
                return yield* reconcile(
                  "payment_for_an_old_purchase_after_purge"
                );
              }
              const occurredAt = date(event.providerOccurredAt ?? null);
              if (occurredAt === undefined) {
                return yield* reconcile("invalid_provider_event_time");
              }
              if (
                event._tag === "UnrecognizedSubscriptionChanged" ||
                event._tag === "AddonSubscriptionChanged"
              ) {
                return yield* reconcile("unsupported_agency_product");
              }
              if (event._tag === "TransactionChanged") {
                yield* lockProviderTransaction(
                  sql,
                  event.providerTransactionId
                );
                const previous = yield* sql<{
                  billingAccountId: string;
                  status: string;
                  metadata: Record<string, unknown>;
                }>`SELECT billing_account_id, status, metadata FROM transactions WHERE provider_transaction_id = ${event.providerTransactionId} FOR UPDATE`;
                if (
                  previous[0] &&
                  previous[0].billingAccountId !== account.id
                ) {
                  return yield* reconcile("transaction_account_mismatch");
                }
                const previousTime =
                  previous[0]?.metadata.accountProviderOccurredAt;
                if (
                  typeof previousTime === "string" &&
                  (occurredAt === null ||
                    new Date(previousTime).getTime() > occurredAt.getTime())
                ) {
                  return { applied: false, stale: true, reconciled: false };
                }
                if (
                  previous[0]?.status === "succeeded" &&
                  event.status !== "succeeded"
                ) {
                  return yield* reconcile("paid_transaction_status_regression");
                }
                yield* sql`INSERT INTO transactions (id, billing_account_id, billing_owner_user_id, provider_transaction_id, amount_minor, currency, status, metadata)
            VALUES (${makeId(TransactionId)}, ${account.id}, NULL, ${event.providerTransactionId}, ${event.amountMinor}, ${event.currency}, ${event.status}, ${JSON.stringify({ ...event.metadata, accountProviderOccurredAt: occurredAt?.toISOString() ?? null })}::jsonb)
            ON CONFLICT (provider_transaction_id) DO UPDATE SET status = EXCLUDED.status, metadata = EXCLUDED.metadata WHERE transactions.billing_account_id = EXCLUDED.billing_account_id`;
                return { applied: true, stale: false, reconciled: false };
              }
              if (occurredAt === null) {
                return yield* reconcile("missing_provider_event_time");
              }
              if (remoteCustomer === null || remoteSubscription === null) {
                return yield* reconcile(
                  "missing_provider_subscription_identity"
                );
              }
              if (
                event.plan !== "VIBE" ||
                intent.plan !== "VIBE" ||
                event.providerProductId !==
                  billingProductId(
                    providerConfig.environment,
                    intent.plan,
                    intent.billingInterval,
                    intent.currency
                  ) ||
                (event.currency !== null &&
                  event.currency !== intent.currency) ||
                (event.billingInterval !== null &&
                  event.billingInterval !== intent.billingInterval)
              ) {
                return yield* reconcile("checkout_catalog_product_mismatch");
              }
              if (
                current?.providerUpdatedAt &&
                (occurredAt === null ||
                  occurredAt.getTime() < current.providerUpdatedAt.getTime())
              ) {
                return { applied: false, stale: true, reconciled: false };
              }
              if (
                current?.providerSubscriptionId &&
                current.providerSubscriptionId !== remoteSubscription &&
                (yield* accountSubscriptionActive(account.id).pipe(
                  Effect.provideService(SqlClient.SqlClient, sql)
                ))
              ) {
                return yield* reconcile(
                  "another_subscription_is_already_active"
                );
              }
              const periodStart = date(event.currentPeriodStart);
              const periodEnd = date(event.currentPeriodEnd);
              if (
                periodStart === undefined ||
                periodEnd === undefined ||
                (periodStart && periodEnd && periodEnd <= periodStart)
              ) {
                return yield* reconcile("invalid_subscription_period");
              }
              if (remoteCustomer !== null && !providerBinding[0]) {
                yield* sql`INSERT INTO billing_provider_accounts (billing_account_id, provider_customer_id) VALUES (${account.id}, ${remoteCustomer})`;
              }
              yield* sql`INSERT INTO subscriptions (id, billing_account_id, billing_owner_user_id, provider_customer_id, provider_subscription_id, checkout_intent_id, plan, status, current_period_start, current_period_end, billing_interval, currency, recurring_amount_minor, cancel_at_period_end, provider_updated_at, paid_since)
          VALUES (${makeId(SubscriptionId)}, ${account.id}, NULL, ${remoteCustomer}, ${event.providerSubscriptionId}, ${intent.id}, ${event.plan}, ${event.status}, ${periodStart}, ${periodEnd}, ${intent.billingInterval}, ${intent.currency}, ${event.recurringAmountMinor}, ${event.cancelAtPeriodEnd}, ${occurredAt}, ${event.status === "active" || event.status === "trialing" ? (periodStart ?? occurredAt ?? new Date()) : null})
          ON CONFLICT (billing_account_id) DO UPDATE SET provider_customer_id = COALESCE(EXCLUDED.provider_customer_id, subscriptions.provider_customer_id), provider_subscription_id = EXCLUDED.provider_subscription_id, checkout_intent_id = EXCLUDED.checkout_intent_id,
            plan = EXCLUDED.plan, status = EXCLUDED.status,
            monthly_posts = CASE WHEN (subscriptions.current_period_start IS DISTINCT FROM EXCLUDED.current_period_start OR subscriptions.provider_subscription_id IS DISTINCT FROM EXCLUDED.provider_subscription_id) THEN 0 ELSE subscriptions.monthly_posts END,
            api_requests_per_month = CASE WHEN (subscriptions.current_period_start IS DISTINCT FROM EXCLUDED.current_period_start OR subscriptions.provider_subscription_id IS DISTINCT FROM EXCLUDED.provider_subscription_id) THEN 0 ELSE subscriptions.api_requests_per_month END,
            dms_sent = CASE WHEN (subscriptions.current_period_start IS DISTINCT FROM EXCLUDED.current_period_start OR subscriptions.provider_subscription_id IS DISTINCT FROM EXCLUDED.provider_subscription_id) THEN 0 ELSE subscriptions.dms_sent END,
            dms_skipped = CASE WHEN (subscriptions.current_period_start IS DISTINCT FROM EXCLUDED.current_period_start OR subscriptions.provider_subscription_id IS DISTINCT FROM EXCLUDED.provider_subscription_id) THEN 0 ELSE subscriptions.dms_skipped END,
            transcriptions_used = CASE WHEN (subscriptions.current_period_start IS DISTINCT FROM EXCLUDED.current_period_start OR subscriptions.provider_subscription_id IS DISTINCT FROM EXCLUDED.provider_subscription_id) THEN 0 ELSE subscriptions.transcriptions_used END,
            current_period_start = EXCLUDED.current_period_start, current_period_end = EXCLUDED.current_period_end, billing_interval = EXCLUDED.billing_interval, currency = EXCLUDED.currency,
            recurring_amount_minor = EXCLUDED.recurring_amount_minor, cancel_at_period_end = EXCLUDED.cancel_at_period_end, provider_updated_at = EXCLUDED.provider_updated_at, paid_since = COALESCE(subscriptions.paid_since, EXCLUDED.paid_since)`;
              yield* sql`UPDATE billing_checkout_intents SET status = 'completed', provider_subscription_id = ${event.providerSubscriptionId} WHERE id = ${intent.id}`;
              if (event.status === "active" || event.status === "trialing") {
                // The signed event has proved this exact intent, catalog and isolated
                // customer/subscription. Other unresolved operations remain held.
                yield* sql`UPDATE billing_payment_reconciliation SET status = 'resolved', resolution = 'Verified subscription event confirmed the matching checkout intent', resolved_at = now() WHERE billing_account_id = ${account.id} AND reason = 'provider_checkout_outcome_unknown' AND payload->>'checkoutIntentId' = ${intent.id} AND status = 'open'`;
                yield* sql`UPDATE billing_checkout_intents SET provider_operation_token = NULL, provider_operation_started_at = NULL WHERE id = ${intent.id}`;
              }
              const workspaces = yield* sql<{
                id: string;
              }>`SELECT id FROM workspaces WHERE billing_account_id = ${account.id} AND deleted_at IS NULL ORDER BY created_at, id LIMIT 1`;
              if (workspaces[0]) {
                yield* jobs.enqueue({
                  workspaceId: workspaces[0].id,
                  payload: {
                    _tag: "ReconcileBillingAccount",
                    billingAccountId: account.id,
                  },
                  runAt: new Date(),
                  idempotencyKey: `account-billing-reconcile:${event.eventId}`,
                });
              }
              if (
                event.providerEventType === "subscription.cancelled" ||
                event.providerEventType === "subscription.expired"
              ) {
                yield* sql`UPDATE cancellation_requests SET status = 'effective' WHERE billing_account_id = ${account.id} AND provider_subscription_id = ${event.providerSubscriptionId} AND status = 'scheduled'`;
                yield* stopBillingAccountWorkspaceWork(account.id).pipe(
                  Effect.provideService(SqlClient.SqlClient, sql)
                );
              } else if (
                (event.status === "active" || event.status === "trialing") &&
                !event.cancelAtPeriodEnd
              ) {
                // Provider operation claims are intentionally retained. A webhook
                // cannot prove that an ambiguous wallet credit/cancel request failed.
                yield* sql`UPDATE cancellation_requests SET status = 'reactivated', data_deletion_at = NULL
            WHERE billing_account_id = ${account.id} AND provider_subscription_id IN (${event.providerSubscriptionId}, ${current?.providerSubscriptionId ?? event.providerSubscriptionId}) AND status IN ('scheduled', 'effective')`;
              }
              return { applied: true, stale: false, reconciled: false };
            })
          )
          .pipe(Effect.catchTag("SqlError", Effect.die));
      });
      return AccountBillingWebhookService.of({ resolveTarget, apply });
    })
  );
}
