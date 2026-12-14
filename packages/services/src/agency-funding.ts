import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "@delulu/contracts";
import type { AuthContext } from "@delulu/core";
import {
  AgencyCheckout,
  type AgencyFundingView,
} from "@delulu/core/domain/agency-funding";
import { getPlanLimits } from "@delulu/payments/plans";
import { Clock, Context, Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { BillingProviderService } from "./billing-provider";
import {
  type BrandPresentationRow,
  toBrandPresentation,
} from "./brand-presentation";
import { EntitlementPolicy } from "./entitlements";
import { requireFirstPartySession } from "./first-party-session";
import {
  accountSubscriptionActive,
  requireBillingAccountAuthority,
  subscriptionActivePredicate,
} from "./workspace-billing";

type FundingError =
  | ConflictError
  | ForbiddenError
  | NotFoundError
  | ValidationError;
type CheckoutInput = typeof AgencyCheckout.Type;
interface IntentRow {
  readonly id: string;
  readonly plan: string;
  readonly billingInterval: string;
  readonly currency: string;
  readonly checkoutUrl: string | null;
  readonly status: string;
  readonly expiresAt: Date;
  readonly purpose: "purchase" | "recovery" | "fresh_start";
}

export class AgencyFundingService extends Context.Service<
  AgencyFundingService,
  {
    readonly list: (auth: AuthContext) => Effect.Effect<
      {
        readonly data: readonly {
          readonly agencyId: string;
          readonly accountId: string;
          readonly name: string;
        }[];
      },
      FundingError
    >;
    readonly get: (
      auth: AuthContext,
      agencyId: string
    ) => Effect.Effect<AgencyFundingView, FundingError>;
    readonly checkout: (
      auth: AuthContext,
      agencyId: string,
      input: CheckoutInput
    ) => Effect.Effect<
      { readonly url: string; readonly intentId: string },
      FundingError
    >;
    readonly resumeCheckout: (
      auth: AuthContext,
      agencyId: string
    ) => Effect.Effect<
      { readonly url: string; readonly intentId: string },
      FundingError
    >;
    readonly portal: (
      auth: AuthContext,
      agencyId: string
    ) => Effect.Effect<{ readonly url: string }, FundingError>;
  }
>()("@delulu/services/AgencyFundingService") {
  static readonly layer = Layer.effect(
    AgencyFundingService,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const provider = yield* BillingProviderService;
      const entitlements = yield* EntitlementPolicy;
      const transaction = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        sql
          .withTransaction(effect)
          .pipe(Effect.catchTag("SqlError", Effect.die));
      const accountFor = Effect.fn("AgencyFundingService.accountFor")(
        function* (auth: AuthContext, agencyId: string) {
          yield* requireFirstPartySession(auth);
          const rows = yield* sql<{
            id: string;
          }>`SELECT id FROM billing_accounts WHERE agency_id = ${agencyId} AND kind = 'agency'`.pipe(
            Effect.orDie
          );
          if (!rows[0]) {
            return yield* new NotFoundError({
              resource: "billing_account",
              message: "Agency billing account not found",
            });
          }
          return yield* requireBillingAccountAuthority(auth, rows[0].id).pipe(
            Effect.provideService(SqlClient.SqlClient, sql)
          );
        }
      );
      const list = Effect.fn("AgencyFundingService.list")(function* (
        auth: AuthContext
      ) {
        yield* requireFirstPartySession(auth);
        const data = yield* sql<{
          agencyId: string;
          accountId: string;
          name: string;
        }>`SELECT a.id AS agency_id, b.id AS account_id, a.name
        FROM billing_account_members m JOIN billing_accounts b ON b.id = m.billing_account_id JOIN agencies a ON a.id = b.agency_id
        WHERE m.user_id = ${auth.userId} AND b.kind = 'agency' AND m.role IN ('owner', 'admin') ORDER BY a.created_at, a.id`.pipe(
          Effect.orDie
        );
        return { data };
      });
      const get = Effect.fn("AgencyFundingService.get")(function* (
        auth: AuthContext,
        agencyId: string
      ) {
        const account = yield* accountFor(auth, agencyId);
        const [view] = yield* sql<
          (BrandPresentationRow | { id: null }) & {
            currentPeriodEnd: Date | null;
            cancelAtPeriodEnd: boolean | null;
            socialAccounts: string | null;
            monthlyPosts: string | null;
            mediaStorageBytes: string | null;
            apiRequestsPerMonth: string | null;
            dmsSent: string | null;
            dmsSkipped: string | null;
            transcriptionsUsed: string | null;
            plan: string | null;
            active: boolean;
            customers: string;
            members: string;
            checkoutPending: boolean;
            reconciliationPending: boolean;
            freshStartRequired: boolean;
            operationPending: boolean;
            purgeInProgress: boolean;
          }
        >`SELECT
        s.plan,s.current_period_end,s.cancel_at_period_end,s.social_accounts::text,s.monthly_posts::text,
        s.media_storage_bytes::text,s.api_requests_per_month::text,s.dms_sent::text,s.dms_skipped::text,s.transcriptions_used::text,
        COALESCE((${subscriptionActivePredicate(sql)}),false) AS active,
        b.id,b.public_slug,b.display_name,b.accent_color,b.logo_url,b.dark_logo_url,
        b.support_url,b.privacy_url,b.terms_url,b.revision,
        (SELECT count(*)::text FROM workspaces WHERE billing_account_id = ${account.accountId} AND deleted_at IS NULL) AS customers,
        (SELECT count(DISTINCT user_id)::text FROM (
          SELECT user_id FROM agency_customer_access WHERE agency_id = ${agencyId} AND revoked_at IS NULL
          UNION SELECT user_id FROM live_workspace_members WHERE workspace_id IN (SELECT id FROM workspaces WHERE billing_account_id = ${account.accountId} AND deleted_at IS NULL)
          UNION SELECT user_id FROM agency_members WHERE agency_id = ${agencyId}
          UNION SELECT user_id FROM billing_account_members WHERE billing_account_id = ${account.accountId}) members) AS members,
        EXISTS (SELECT 1 FROM billing_checkout_intents WHERE billing_account_id = ${account.accountId} AND status IN ('pending', 'ready') AND expires_at > now()) AS checkout_pending,
        EXISTS (SELECT 1 FROM billing_payment_reconciliation WHERE billing_account_id = ${account.accountId} AND status = 'open') AS reconciliation_pending,
        EXISTS (SELECT 1 FROM cancellation_requests c JOIN subscriptions s ON s.billing_account_id = c.billing_account_id AND s.provider_subscription_id = c.provider_subscription_id WHERE c.billing_account_id = ${account.accountId} AND c.status = 'deleted') AS fresh_start_required,
        EXISTS (SELECT 1 FROM cancellation_requests WHERE billing_account_id = ${account.accountId} AND provider_operation IS NOT NULL) OR EXISTS (SELECT 1 FROM billing_checkout_intents WHERE billing_account_id = ${account.accountId} AND provider_operation_token IS NOT NULL) AS operation_pending,
        EXISTS (SELECT 1 FROM cancellation_requests WHERE billing_account_id = ${account.accountId} AND status = 'deleting') AS purge_in_progress
        FROM billing_accounts a
        JOIN billing_account_members m ON m.billing_account_id=a.id AND m.user_id=${auth.userId} AND m.role IN ('owner','admin')
        LEFT JOIN subscriptions s ON s.billing_account_id=a.id
        LEFT JOIN brands b ON b.agency_id=a.agency_id AND b.published
        WHERE a.id=${account.accountId} AND a.agency_id=${agencyId}`.pipe(
          Effect.orDie
        );
        if (!view) {
          return yield* new ForbiddenError({
            message: "You do not have financial authority for this agency",
          });
        }
        const limits = getPlanLimits(view.plan ?? "VIBE");
        return {
          accountId: account.accountId,
          agencyId,
          brand: view.id ? toBrandPresentation(view) : null,
          status: view.active
            ? ("active" as const)
            : view.plan
              ? ("suspended" as const)
              : ("unfunded" as const),
          plan: view.plan,
          currentPeriodEnd: view.currentPeriodEnd?.toISOString() ?? null,
          cancelAtPeriodEnd: view.cancelAtPeriodEnd ?? false,
          usage: {
            socialAccounts: Number(view.socialAccounts ?? 0),
            monthlyPosts: Number(view.monthlyPosts ?? 0),
            mediaStorageBytes: Number(view.mediaStorageBytes ?? 0),
            apiRequestsPerMonth: Number(view.apiRequestsPerMonth ?? 0),
            dmsSent: Number(view.dmsSent ?? 0),
            dmsSkipped: Number(view.dmsSkipped ?? 0),
            transcriptionsUsed: Number(view.transcriptionsUsed ?? 0),
          },
          capacity: {
            customers: limits.organizations,
            members: limits.teamMembers,
            customersUsed: Number(view.customers),
            membersUsed: Number(view.members),
          },
          checkoutPending: view.checkoutPending,
          reconciliationPending: view.reconciliationPending,
          freshStartRequired: view.freshStartRequired,
          operationPending: view.operationPending,
          purgeInProgress: view.purgeInProgress,
        };
      });
      const checkout = Effect.fn("AgencyFundingService.checkout")(function* (
        auth: AuthContext,
        agencyId: string,
        input: CheckoutInput
      ) {
        yield* entitlements.requireBillingEnabled.pipe(
          Effect.mapError(
            () =>
              new ConflictError({
                resource: "billing_account",
                message: "Billing is disabled on this instance",
              })
          )
        );
        const valid = yield* Schema.decodeUnknownEffect(AgencyCheckout)(
          input
        ).pipe(
          Effect.mapError(
            () =>
              new ValidationError({
                message: "Invalid checkout settings",
                issues: [
                  {
                    path: "checkout",
                    message:
                      "Choose the supported team plan, interval and currency",
                  },
                ],
              })
          )
        );
        const now = yield* Clock.currentTimeMillis;
        const account = yield* accountFor(auth, agencyId);
        const prepared = yield* transaction(
          Effect.gen(function* () {
            yield* sql`SELECT id FROM billing_accounts WHERE id = ${account.accountId} FOR UPDATE`.pipe(
              Effect.orDie
            );
            yield* requireBillingAccountAuthority(auth, account.accountId).pipe(
              Effect.provideService(SqlClient.SqlClient, sql)
            );
            const unresolved =
              yield* sql`SELECT id FROM cancellation_requests WHERE billing_account_id = ${account.accountId} AND provider_operation IS NOT NULL LIMIT 1`.pipe(
                Effect.orDie
              );
            if (unresolved[0]) {
              return yield* new ConflictError({
                resource: "billing_account",
                message:
                  "A billing operation has an unresolved provider outcome. Resolve it before starting another checkout.",
              });
            }
            const paymentReview =
              yield* sql`SELECT provider_event_id FROM billing_payment_reconciliation WHERE billing_account_id = ${account.accountId} AND status = 'open' LIMIT 1`.pipe(
                Effect.orDie
              );
            if (paymentReview[0]) {
              return yield* new ConflictError({
                resource: "billing_account",
                message:
                  "An earlier payment needs review before another checkout can start",
              });
            }
            const deleting =
              yield* sql`SELECT id FROM cancellation_requests WHERE billing_account_id = ${account.accountId} AND status = 'deleting' LIMIT 1`.pipe(
                Effect.orDie
              );
            if (deleting[0]) {
              return yield* new ConflictError({
                resource: "billing_account",
                message:
                  "Account data deletion is in progress. Start a new empty setup after deletion has completed.",
              });
            }
            const subscriptions = yield* sql<{
              active: boolean;
              providerSubscriptionId: string | null;
            }>`SELECT status IN ('active', 'trialing') AS active, provider_subscription_id FROM subscriptions WHERE billing_account_id = ${account.accountId}`.pipe(
              Effect.orDie
            );
            const cancellation = yield* sql<{
              id: string;
              status: string;
              dataDeletionAt: Date | null;
              completedAt: Date | null;
            }>`SELECT id, status, data_deletion_at, completed_at FROM cancellation_requests WHERE billing_account_id = ${account.accountId} AND (status = 'deleting' OR provider_subscription_id = ${subscriptions[0]?.providerSubscriptionId ?? null}) ORDER BY created_at DESC LIMIT 1`.pipe(
              Effect.orDie
            );
            const purpose = valid.purpose ?? "purchase";
            if (
              cancellation[0] &&
              (cancellation[0].status === "deleting" ||
                (cancellation[0].status !== "deleted" &&
                  cancellation[0].dataDeletionAt !== null &&
                  cancellation[0].dataDeletionAt.getTime() <= now))
            ) {
              return yield* new ConflictError({
                resource: "billing_account",
                message:
                  "This account's recovery period has ended. Checkout cannot restore deleted data.",
              });
            }
            const deleted =
              cancellation[0]?.status === "deleted" ? cancellation[0] : null;
            if (
              (deleted &&
                (purpose !== "fresh_start" ||
                  valid.acknowledgeDataDeletion !== true ||
                  deleted.completedAt === null)) ||
              (!deleted && purpose === "fresh_start")
            ) {
              return yield* new ConflictError({
                resource: "billing_account",
                message:
                  "Deleted content cannot be restored. Confirm a fresh start with empty customer workspaces after deletion has completed.",
              });
            }
            if (
              yield* accountSubscriptionActive(account.accountId).pipe(
                Effect.provideService(SqlClient.SqlClient, sql)
              )
            ) {
              return yield* new ConflictError({
                resource: "billing_account",
                message:
                  "This agency already has an active subscription. Use billing management to change it.",
              });
            }
            const existing =
              yield* sql<IntentRow>`SELECT id, plan, billing_interval, currency, checkout_url, status, expires_at, purpose FROM billing_checkout_intents WHERE billing_account_id = ${account.accountId} AND idempotency_key = ${valid.idempotencyKey}`.pipe(
                Effect.orDie
              );
            let intent = existing[0];
            if (
              intent &&
              (intent.plan !== valid.plan ||
                intent.billingInterval !== valid.interval ||
                intent.currency !== valid.currency ||
                intent.purpose !== purpose)
            ) {
              return yield* new ConflictError({
                resource: "checkout",
                message:
                  "This checkout request was already used with different settings",
              });
            }
            if (
              intent &&
              (intent.status === "completed" ||
                intent.status === "expired" ||
                intent.expiresAt.getTime() <= now)
            ) {
              return yield* new ConflictError({
                resource: "checkout",
                message:
                  "This checkout request is no longer open. Start a new request.",
              });
            }
            if (!intent) {
              yield* sql`UPDATE billing_checkout_intents SET status = 'expired' WHERE billing_account_id = ${account.accountId} AND status IN ('pending', 'ready') AND expires_at <= now()`.pipe(
                Effect.orDie
              );
              const pending =
                yield* sql`SELECT id FROM billing_checkout_intents WHERE billing_account_id = ${account.accountId} AND status IN ('pending', 'ready') AND expires_at > now()`.pipe(
                  Effect.orDie
                );
              if (pending[0]) {
                return yield* new ConflictError({
                  resource: "checkout",
                  message:
                    "This agency already has an open checkout. Retry that request before starting another.",
                });
              }
              const inserted =
                yield* sql<IntentRow>`INSERT INTO billing_checkout_intents (id, billing_account_id, requested_by_user_id, idempotency_key, plan, billing_interval, currency, purpose, fresh_start_cancellation_id, fresh_start_acknowledged_at, created_at, expires_at)
            VALUES (${crypto.randomUUID()}, ${account.accountId}, ${auth.userId}, ${valid.idempotencyKey}, ${valid.plan}, ${valid.interval}, ${valid.currency}, ${purpose}, ${deleted?.id ?? null}, CASE WHEN ${deleted !== null} THEN clock_timestamp() ELSE NULL END, clock_timestamp(), clock_timestamp() + interval '1 day') RETURNING id, plan, billing_interval, currency, checkout_url, status, expires_at, purpose`.pipe(
                  Effect.orDie
                );
              intent = inserted[0]!;
            }
            const contacts = yield* sql<{
              email: string | null;
              name: string | null;
            }>`SELECT email, name FROM users WHERE id = ${auth.userId}`.pipe(
              Effect.orDie
            );
            if (!contacts[0]?.email) {
              return yield* new ConflictError({
                resource: "billing_contact",
                message: "Add an account email before starting agency checkout",
              });
            }
            const bindings = yield* sql<{
              customerId: string;
            }>`SELECT provider_customer_id AS customer_id FROM billing_provider_accounts WHERE billing_account_id = ${account.accountId}`.pipe(
              Effect.orDie
            );
            const token = crypto.randomUUID();
            if (!intent.checkoutUrl) {
              const operation =
                yield* sql`SELECT id FROM billing_checkout_intents WHERE billing_account_id = ${account.accountId} AND provider_operation_token IS NOT NULL LIMIT 1`.pipe(
                  Effect.orDie
                );
              if (operation[0]) {
                return yield* new ConflictError({
                  resource: "checkout",
                  message:
                    "Checkout is in progress or needs provider confirmation before it can be retried",
                });
              }
              yield* sql`UPDATE billing_checkout_intents SET provider_operation_token = ${token}::uuid, provider_operation_started_at = clock_timestamp() WHERE id = ${intent.id}`.pipe(
                Effect.orDie
              );
            }
            return {
              intent,
              token,
              email: contacts[0].email,
              name: contacts[0].name ?? "Agency",
              customerId: bindings[0]?.customerId,
            };
          })
        );
        if (prepared.intent.checkoutUrl) {
          return {
            url: prepared.intent.checkoutUrl,
            intentId: prepared.intent.id,
          };
        }
        return yield* Effect.gen(function* () {
          let customerId = prepared.customerId;
          if (!customerId) {
            const createdCustomer = yield* provider.createAccountCustomer({
              accountId: account.accountId,
              email: prepared.email,
              name: prepared.name,
            });
            const binding = yield* transaction(
              Effect.gen(function* () {
                yield* sql`SELECT id FROM billing_accounts WHERE id = ${account.accountId} FOR UPDATE`.pipe(
                  Effect.orDie
                );
                yield* requireBillingAccountAuthority(
                  auth,
                  account.accountId
                ).pipe(Effect.provideService(SqlClient.SqlClient, sql));
                yield* sql`SELECT pg_advisory_xact_lock(hashtextextended(${JSON.stringify(["billing-provider-customer", createdCustomer.customerId])}, 0))`.pipe(
                  Effect.orDie
                );
                const previous = yield* sql<{
                  providerCustomerId: string;
                }>`SELECT provider_customer_id FROM billing_provider_accounts WHERE billing_account_id = ${account.accountId}`.pipe(
                  Effect.orDie
                );
                if (previous[0]) {
                  return {
                    customerId: previous[0].providerCustomerId,
                    conflict: false,
                  };
                }
                const other =
                  yield* sql`SELECT billing_account_id FROM billing_provider_accounts WHERE provider_customer_id = ${createdCustomer.customerId} AND billing_account_id <> ${account.accountId}
            UNION SELECT billing_account_id FROM subscriptions WHERE provider_customer_id = ${createdCustomer.customerId} AND billing_account_id <> ${account.accountId}`.pipe(
                    Effect.orDie
                  );
                if (other[0]) {
                  yield* sql`INSERT INTO billing_payment_reconciliation (provider_event_id, billing_account_id, reason, provider_customer_id, payload)
              VALUES (${`customer-identity:${prepared.intent.id}`}, ${account.accountId}, 'provider_customer_is_not_isolated', ${createdCustomer.customerId}, ${JSON.stringify({ checkoutIntentId: prepared.intent.id })}::jsonb) ON CONFLICT DO NOTHING`.pipe(
                    Effect.orDie
                  );
                  return {
                    customerId: createdCustomer.customerId,
                    conflict: true,
                  };
                }
                yield* sql`INSERT INTO billing_provider_accounts (billing_account_id, provider_customer_id) VALUES (${account.accountId}, ${createdCustomer.customerId})`.pipe(
                  Effect.orDie
                );
                return {
                  customerId: createdCustomer.customerId,
                  conflict: false,
                };
              })
            );
            if (binding.conflict) {
              return yield* new ConflictError({
                resource: "billing_customer",
                message:
                  "The provider returned a billing customer already used by another account. Agency checkout is blocked until this is resolved.",
              });
            }
            customerId = binding.customerId;
          }
          // The committed claim allows one provider attempt. Unknown outcomes retain
          // the claim until confirmed; saved checkout URLs are safe to resume.
          const created = yield* provider.checkoutAccount({
            agencyId,
            billingAccountId: account.accountId,
            checkoutIntentId: prepared.intent.id,
            customerId,
            email: prepared.email,
            name: prepared.name,
            plan: valid.plan,
            billingInterval: valid.interval,
            currency: valid.currency,
            purpose: prepared.intent.purpose,
            idempotencyKey: `agency-checkout:${prepared.intent.id}`,
          });
          yield* transaction(
            Effect.gen(function* () {
              yield* sql`SELECT id FROM billing_accounts WHERE id = ${account.accountId} FOR UPDATE`.pipe(
                Effect.orDie
              );
              yield* sql`UPDATE billing_checkout_intents SET checkout_url = ${created.url}, provider_session_id = ${created.sessionId}, status = CASE WHEN status = 'completed' THEN status ELSE 'ready' END, provider_operation_token = NULL, provider_operation_started_at = NULL WHERE id = ${prepared.intent.id} AND billing_account_id = ${account.accountId} AND provider_operation_token = ${prepared.token}::uuid`.pipe(
                Effect.orDie
              );
            })
          );
          return { url: created.url, intentId: prepared.intent.id };
        }).pipe(
          Effect.catch((error) =>
            Effect.gen(function* () {
              const rejected =
                error._tag === "BillingOperationFailure" &&
                error.outcome === "rejected";
              yield* transaction(
                Effect.gen(function* () {
                  yield* sql`SELECT id FROM billing_accounts WHERE id = ${account.accountId} FOR UPDATE`.pipe(
                    Effect.orDie
                  );
                  if (rejected) {
                    yield* sql`UPDATE billing_checkout_intents SET provider_operation_token = NULL, provider_operation_started_at = NULL WHERE id = ${prepared.intent.id} AND provider_operation_token = ${prepared.token}::uuid`.pipe(
                      Effect.orDie
                    );
                  } else if (
                    !(
                      error._tag === "ConflictError" &&
                      error.resource === "billing_customer"
                    )
                  ) {
                    yield* sql`INSERT INTO billing_payment_reconciliation (provider_event_id, billing_account_id, reason, payload) VALUES (${`checkout-operation:${prepared.intent.id}:${prepared.token}`}, ${account.accountId}, 'provider_checkout_outcome_unknown', ${JSON.stringify({ checkoutIntentId: prepared.intent.id })}::jsonb) ON CONFLICT DO NOTHING`.pipe(
                      Effect.orDie
                    );
                  }
                })
              );
              return yield* new ConflictError({
                resource: "checkout",
                message: rejected
                  ? error.message
                  : "Checkout needs provider confirmation before another payment can start. Contact support.",
              });
            })
          )
        );
      });
      const portal = Effect.fn("AgencyFundingService.portal")(function* (
        auth: AuthContext,
        agencyId: string
      ) {
        const account = yield* accountFor(auth, agencyId);
        const rows = yield* sql<{
          customerId: string;
        }>`SELECT provider_customer_id AS customer_id FROM billing_provider_accounts WHERE billing_account_id = ${account.accountId}`.pipe(
          Effect.orDie
        );
        if (!rows[0]) {
          return yield* new NotFoundError({
            resource: "billing_customer",
            message: "This agency has no provider billing account yet",
          });
        }
        return { url: yield* provider.portal(rows[0].customerId) };
      });
      const resumeCheckout = Effect.fn("AgencyFundingService.resumeCheckout")(
        function* (auth: AuthContext, agencyId: string) {
          const account = yield* accountFor(auth, agencyId);
          const rows = yield* sql<{
            plan: string;
            billingInterval: "MONTHLY" | "YEARLY";
            currency: "USD" | "INR";
            idempotencyKey: string;
            purpose: "purchase" | "recovery" | "fresh_start";
          }>`SELECT plan, billing_interval, currency, idempotency_key, purpose FROM billing_checkout_intents WHERE billing_account_id = ${account.accountId} AND status IN ('pending', 'ready') AND expires_at > now() ORDER BY created_at DESC LIMIT 1`.pipe(
            Effect.orDie
          );
          const intent = rows[0];
          if (!intent || intent.plan !== "VIBE") {
            return yield* new NotFoundError({
              resource: "checkout",
              message: "No open agency checkout found",
            });
          }
          return yield* checkout(auth, agencyId, {
            plan: "VIBE",
            interval: intent.billingInterval,
            currency: intent.currency,
            idempotencyKey: intent.idempotencyKey,
            purpose: intent.purpose,
            acknowledgeDataDeletion: intent.purpose === "fresh_start",
          });
        }
      );
      return AgencyFundingService.of({
        list,
        get,
        checkout,
        resumeCheckout,
        portal,
      });
    })
  );
}
