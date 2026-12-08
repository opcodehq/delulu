import { ConflictError, NotFoundError } from "@delulu/contracts";
import type { AuthContext } from "@delulu/core";
import { Context, DateTime, Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { makeAccountRetention } from "./account-retention";
import {
  BillingOperationFailure,
  type BillingOperationKind,
  claimBillingOperation,
  lockBillingAccount,
  requireNoBillingOperation,
} from "./billing-operation";
import {
  BillingProviderConfig,
  BillingProviderService,
} from "./billing-provider";
import { makeCancellationNotifications } from "./cancellation-notifications";
import {
  CANCELLATION_CONFIRMATION,
  type CancellationReason,
  cancellationDeletionAt,
  canOfferMonthlySave,
} from "./cancellation-policy";
import { JobService } from "./jobs";
import { MessagingService } from "./messaging";
import { R2Service } from "./r2";
import {
  requireBillingAccountAuthority,
  resolveBillingAccount,
} from "./workspace-billing";

export interface CancellationImpactView {
  readonly workspaces: number;
  readonly members: number;
  readonly posts: number;
  readonly scheduledPosts: number;
  readonly articles?: number;
  readonly scheduledArticles?: number;
  readonly cmsConnections?: number;
  readonly workspaceFiles?: number;
  readonly automations: number;
  readonly connections: number;
  readonly apiKeys: number;
  readonly mediaItems: number;
  readonly mediaBytes: number;
  readonly automationContacts: number;
  readonly automationRuns: number;
  readonly transcriptions: number;
  readonly workspaceNames: readonly string[];
}

export interface CancellationView {
  readonly id: string | null;
  readonly status: string | null;
  readonly reason: CancellationReason | null;
  readonly comment: string | null;
  readonly currentPeriodEnd: string | null;
  readonly dataDeletionAt: string | null;
  readonly impact: CancellationImpactView;
  readonly canOfferSave: boolean;
  readonly offerAmountMinor: number | null;
  readonly offerCurrency: string | null;
  readonly calendarReference: string | null;
  readonly calendarBookingAt: string | null;
  readonly recoveryUrl: string | null;
  readonly canManageCancellation: boolean;
  readonly pendingOperation?: {
    readonly kind: BillingOperationKind | "checkout";
    readonly startedAt: string;
  } | null;
}

interface SubscriptionRow {
  status: string;
  providerSubscriptionId: string | null;
  providerCustomerId: string | null;
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
  billingInterval: string | null;
  currency: string | null;
  recurringAmountMinor: string | number | null;
  plan: string;
}

interface GrantableSaveSubscription extends SubscriptionRow {
  providerCustomerId: string;
  currency: string;
  recurringAmountMinor: string | number;
}

const canGrantMonthlySave = (
  subscription: SubscriptionRow,
  saveAlreadyUsed: boolean
): subscription is GrantableSaveSubscription =>
  canOfferMonthlySave({
    billingPeriod: subscription.billingInterval,
    currentPeriodStart: subscription.currentPeriodStart,
    saveAlreadyUsed,
  }) &&
  Boolean(
    subscription.providerCustomerId &&
      subscription.recurringAmountMinor &&
      Number(subscription.recurringAmountMinor) > 0 &&
      subscription.currency
  );

interface RequestRow {
  id: string;
  status: string;
  reason: CancellationReason;
  comment: string | null;
  impact: CancellationImpactView;
  scheduledFor: Date | null;
  dataDeletionAt: Date | null;
  saveOfferAccepted: boolean;
  offerAmountMinor: string | number | null;
  offerCurrency: string | null;
  calendarBookingAt: Date | null;
  providerSubscriptionId: string;
  providerOperation: BillingOperationKind | null;
  operationToken: string | null;
  operationStartedAt: Date | null;
}

const emptyImpact: CancellationImpactView = {
  workspaces: 0,
  members: 0,
  posts: 0,
  scheduledPosts: 0,
  automations: 0,
  connections: 0,
  apiKeys: 0,
  mediaItems: 0,
  mediaBytes: 0,
  automationContacts: 0,
  automationRuns: 0,
  transcriptions: 0,
  workspaceNames: [],
};

const iso = (value: Date | null): string | null =>
  value ? DateTime.formatIso(DateTime.fromDateUnsafe(value)) : null;

const hashReference = (reference: string) =>
  Effect.promise(async () => {
    const bytes = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(reference)
    );
    return [...new Uint8Array(bytes)]
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
  });

export class CancellationService extends Context.Service<
  CancellationService,
  {
    readonly get: (
      billingOwnerUserId: string
    ) => Effect.Effect<CancellationView, NotFoundError>;
    readonly portal: (
      billingOwnerUserId: string
    ) => Effect.Effect<string, NotFoundError | ConflictError>;
    readonly start: (input: {
      readonly billingOwnerUserId: string;
      readonly reason: CancellationReason;
      readonly comment?: string;
    }) => Effect.Effect<CancellationView, NotFoundError | ConflictError>;
    readonly acceptOffer: (input: {
      readonly billingOwnerUserId: string;
      readonly requestId: string;
    }) => Effect.Effect<CancellationView, NotFoundError | ConflictError>;
    readonly schedule: (input: {
      readonly billingOwnerUserId: string;
      readonly requestId: string;
      readonly confirmation: string;
    }) => Effect.Effect<CancellationView, NotFoundError | ConflictError>;
    readonly reactivate: (input: {
      readonly billingOwnerUserId: string;
      readonly requestId: string;
    }) => Effect.Effect<CancellationView, NotFoundError | ConflictError>;
    readonly abandon: (input: {
      readonly billingOwnerUserId: string;
      readonly requestId: string;
    }) => Effect.Effect<CancellationView, NotFoundError | ConflictError>;
    readonly getAccount: (
      billingAccountId: string,
      auth: AuthContext
    ) => Effect.Effect<CancellationView, NotFoundError | ConflictError>;
    readonly portalAccount: (
      billingAccountId: string,
      auth: AuthContext
    ) => Effect.Effect<string, NotFoundError | ConflictError>;
    readonly startAccount: (input: {
      readonly billingAccountId: string;
      readonly auth: AuthContext;
      readonly reason: CancellationReason;
      readonly comment?: string;
    }) => Effect.Effect<CancellationView, NotFoundError | ConflictError>;
    readonly acceptOfferAccount: (input: {
      readonly billingAccountId: string;
      readonly auth: AuthContext;
      readonly requestId: string;
    }) => Effect.Effect<CancellationView, NotFoundError | ConflictError>;
    readonly scheduleAccount: (input: {
      readonly billingAccountId: string;
      readonly auth: AuthContext;
      readonly requestId: string;
      readonly confirmation: string;
    }) => Effect.Effect<CancellationView, NotFoundError | ConflictError>;
    readonly reactivateAccount: (input: {
      readonly billingAccountId: string;
      readonly auth: AuthContext;
      readonly requestId: string;
    }) => Effect.Effect<CancellationView, NotFoundError | ConflictError>;
    readonly abandonAccount: (input: {
      readonly billingAccountId: string;
      readonly auth: AuthContext;
      readonly requestId: string;
    }) => Effect.Effect<CancellationView, NotFoundError | ConflictError>;
    readonly handleCalendar: (input: {
      readonly event:
        | "BOOKING_CREATED"
        | "BOOKING_RESCHEDULED"
        | "BOOKING_CANCELLED";
      readonly reference: string;
      readonly bookingUid: string;
      readonly bookingAt?: string;
      readonly attendeeEmail?: string;
    }) => Effect.Effect<boolean>;
    readonly runRetention: (requestId: string) => Effect.Effect<number | null>;
  }
>()("@delulu/services/CancellationService") {
  static readonly layer = Layer.effect(
    CancellationService,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const jobs = yield* JobService;
      const billingProvider = yield* BillingProviderService;
      const providerConfig = yield* BillingProviderConfig;
      const messaging = yield* MessagingService;
      const r2 = yield* R2Service;
      const notifications = makeCancellationNotifications(
        sql,
        messaging,
        providerConfig.appBaseUrl
      );

      const personalAccount = Effect.fn("CancellationService.personalAccount")(
        function* (ownerId: string) {
          return (yield* resolveBillingAccount({ ownerUserId: ownerId }).pipe(
            Effect.provideService(SqlClient.SqlClient, sql)
          )).accountId;
        }
      );
      const subscription = Effect.fn("CancellationService.subscription")(
        function* (accountId: string) {
          const rows =
            yield* sql<SubscriptionRow>`SELECT status, provider_subscription_id, provider_customer_id,
          COALESCE(paid_since, current_period_start) AS current_period_start, current_period_end,
          billing_interval, currency, recurring_amount_minor, plan FROM subscriptions WHERE billing_account_id = ${accountId}`.pipe(
              Effect.orDie
            );
          if (!rows[0]?.providerSubscriptionId) {
            return yield* new NotFoundError({
              message: "Paid subscription not found",
              resource: "subscription",
            });
          }
          return rows[0];
        }
      );
      const impact = Effect.fn("CancellationService.impact")(function* (
        accountId: string
      ) {
        const rows = yield* sql<Record<string, unknown>>`WITH owned AS (
          SELECT id, name FROM workspaces WHERE billing_account_id = ${accountId} AND deleted_at IS NULL
        ) SELECT
          (SELECT count(*) FROM owned)::text AS workspaces,
          (SELECT count(DISTINCT wm.user_id) FROM live_workspace_members wm JOIN owned o ON o.id = wm.workspace_id)::text AS members,
          (SELECT count(*) FROM posts p JOIN owned o ON o.id = p.workspace_id)::text AS posts,
          (SELECT count(*) FROM posts p JOIN owned o ON o.id = p.workspace_id WHERE p.status IN ('scheduled','publishing'))::text AS scheduled_posts,
          (SELECT count(*) FROM articles a JOIN owned o ON o.id = a.workspace_id)::text AS articles,
          (SELECT count(*) FROM article_publications p JOIN owned o ON o.id = p.workspace_id WHERE p.status IN ('queued','running'))::text AS scheduled_articles,
          (SELECT count(*) FROM cms_connections c JOIN owned o ON o.id = c.workspace_id WHERE c.disconnected_at IS NULL)::text AS cms_connections,
          (SELECT count(*) FROM automations a JOIN owned o ON o.id = a.workspace_id)::text AS automations,
          (SELECT count(*) FROM active_connections c JOIN owned o ON o.id = c.workspace_id)::text AS connections,
          (SELECT count(*) FROM api_keys k JOIN owned o ON o.id = k.workspace_id)::text AS api_keys,
          (SELECT count(*) FROM media m JOIN owned o ON o.id = m.workspace_id)::text AS media_items,
          (SELECT COALESCE(sum(m.size_bytes),0) FROM media m JOIN owned o ON o.id = m.workspace_id)::text AS media_bytes,
          (SELECT count(*) FROM workspace_files f JOIN owned o ON o.id = f.workspace_id)::text AS workspace_files,
          (SELECT count(*) FROM automation_contacts c JOIN owned o ON o.id = c.workspace_id)::text AS automation_contacts,
          (SELECT count(*) FROM automation_runs r JOIN owned o ON o.id = r.workspace_id)::text AS automation_runs,
          (SELECT count(*) FROM transcriptions t JOIN owned o ON o.id = t.workspace_id)::text AS transcriptions,
          (SELECT COALESCE(json_agg(name ORDER BY name),'[]'::json) FROM owned) AS workspace_names`.pipe(
          Effect.orDie
        );
        const row = rows[0];
        if (!row) {
          return emptyImpact;
        }
        return {
          workspaces: Number(row.workspaces),
          members: Number(row.members),
          posts: Number(row.posts),
          scheduledPosts: Number(row.scheduledPosts),
          articles: Number(row.articles),
          scheduledArticles: Number(row.scheduledArticles),
          cmsConnections: Number(row.cmsConnections),
          workspaceFiles: Number(row.workspaceFiles),
          automations: Number(row.automations),
          connections: Number(row.connections),
          apiKeys: Number(row.apiKeys),
          mediaItems: Number(row.mediaItems),
          mediaBytes: Number(row.mediaBytes),
          automationContacts: Number(row.automationContacts),
          automationRuns: Number(row.automationRuns),
          transcriptions: Number(row.transcriptions),
          workspaceNames: (row.workspaceNames ?? []) as string[],
        } satisfies CancellationImpactView;
      });
      const activeRequest = (accountId: string, subscriptionId: string) =>
        sql<RequestRow>`SELECT * FROM cancellation_requests
        WHERE billing_account_id = ${accountId} AND (provider_operation IS NOT NULL OR
          (provider_subscription_id = ${subscriptionId} AND status IN ('open','call_booked','offer_accepted','scheduled','effective','deleting','deleted')))
        ORDER BY (provider_operation IS NOT NULL) DESC, created_at DESC LIMIT 1`.pipe(
          Effect.orDie
        );
      const alreadyUsedOffer = (accountId: string) =>
        sql<{
          used: boolean;
        }>`SELECT EXISTS(SELECT 1 FROM cancellation_requests WHERE billing_account_id = ${accountId} AND save_offer_accepted = true) AS used`.pipe(
          Effect.map((rows) => rows[0]?.used ?? false),
          Effect.orDie
        );
      const view = Effect.fn("CancellationService.view")(function* (
        accountId: string,
        calendarReference: string | null = null,
        recoveryUrl: string | null = null
      ) {
        const sub = yield* subscription(accountId);
        const request = (yield* activeRequest(
          accountId,
          sub.providerSubscriptionId!
        ))[0];
        const used = yield* alreadyUsedOffer(accountId);
        const checkoutClaims = yield* sql<{
          startedAt: Date;
        }>`SELECT provider_operation_started_at AS started_at FROM billing_checkout_intents WHERE billing_account_id = ${accountId} AND provider_operation_token IS NOT NULL LIMIT 1`.pipe(
          Effect.orDie
        );
        const checkoutPending = checkoutClaims[0];
        return {
          id: request?.id ?? null,
          status: request?.status ?? null,
          reason: request?.reason ?? null,
          comment: request?.comment ?? null,
          currentPeriodEnd: iso(sub.currentPeriodEnd),
          dataDeletionAt: request?.dataDeletionAt
            ? iso(request.dataDeletionAt)
            : sub.currentPeriodEnd
              ? iso(cancellationDeletionAt(sub.currentPeriodEnd))
              : null,
          impact: request?.impact ?? (yield* impact(accountId)),
          canOfferSave:
            !(checkoutPending || request?.providerOperation) &&
            canGrantMonthlySave(sub, used),
          offerAmountMinor: request?.offerAmountMinor
            ? Number(request.offerAmountMinor)
            : sub.recurringAmountMinor
              ? Number(sub.recurringAmountMinor)
              : null,
          offerCurrency: request?.offerCurrency ?? sub.currency,
          calendarReference,
          calendarBookingAt: request ? iso(request.calendarBookingAt) : null,
          recoveryUrl,
          canManageCancellation: true,
          pendingOperation: checkoutPending
            ? {
                kind: "checkout" as const,
                startedAt: checkoutPending.startedAt.toISOString(),
              }
            : request?.providerOperation && request.operationStartedAt
              ? {
                  kind: request.providerOperation,
                  startedAt: request.operationStartedAt.toISOString(),
                }
              : null,
        } satisfies CancellationView;
      });
      const requireRequest = Effect.fn("CancellationService.requireRequest")(
        function* (accountId: string, requestId: string) {
          const rows =
            yield* sql<RequestRow>`SELECT * FROM cancellation_requests WHERE id = ${requestId} AND billing_account_id = ${accountId} FOR UPDATE`.pipe(
              Effect.orDie
            );
          if (!rows[0]) {
            return yield* new NotFoundError({
              message: "Cancellation request not found",
              resource: "cancellation_request",
            });
          }
          return rows[0];
        }
      );
      const requireCurrentSubscription = Effect.fn(
        "CancellationService.requireCurrentSubscription"
      )(function* (accountId: string, request: RequestRow) {
        const sub = yield* subscription(accountId);
        if (sub.providerSubscriptionId !== request.providerSubscriptionId) {
          return yield* new ConflictError({
            message:
              "The subscription changed. Reload billing before taking another action.",
            resource: "cancellation_request",
          });
        }
        return sub;
      });
      const providerOperation = Effect.fn(
        "CancellationService.providerOperation"
      )(function* <A>(input: {
        readonly accountId: string;
        readonly requestId: string;
        readonly token: string;
        readonly kind: BillingOperationKind;
        readonly effect: Effect.Effect<
          A,
          ConflictError | BillingOperationFailure
        >;
        readonly finalize: (
          result: A,
          request: RequestRow
        ) => Effect.Effect<void, NotFoundError | ConflictError>;
      }) {
        const result = yield* input.effect.pipe(
          Effect.timeout("30 seconds"),
          Effect.result
        );
        if (result._tag === "Failure") {
          const rejected =
            result.failure instanceof BillingOperationFailure &&
            result.failure.outcome === "rejected";
          if (rejected) {
            yield* sql
              .withTransaction(
                Effect.gen(function* () {
                  yield* lockBillingAccount(sql, input.accountId);
                  const request = yield* requireRequest(
                    input.accountId,
                    input.requestId
                  );
                  if (request.operationToken !== input.token) {
                    return;
                  }
                  yield* sql`UPDATE cancellation_requests SET provider_operation = NULL, operation_token = NULL, operation_started_at = NULL,
                save_offer_accepted = CASE WHEN ${input.kind === "offer"} THEN false ELSE save_offer_accepted END
                WHERE id = ${input.requestId} AND operation_token = ${input.token}::uuid`;
                })
              )
              .pipe(Effect.orDie);
          }
          return yield* new ConflictError({
            resource: "cancellation_request",
            message: rejected
              ? result.failure.message
              : "The billing provider did not confirm this update. Refresh billing status or contact support before another action.",
          });
        }
        yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* lockBillingAccount(sql, input.accountId);
              const request = yield* requireRequest(
                input.accountId,
                input.requestId
              );
              if (request.operationToken !== input.token) {
                return yield* new ConflictError({
                  resource: "cancellation_request",
                  message:
                    "This billing operation was superseded. Reload its confirmed status.",
                });
              }
              yield* requireCurrentSubscription(input.accountId, request);
              yield* input.finalize(result.success, request);
              yield* sql`UPDATE cancellation_requests SET provider_operation = NULL, operation_token = NULL, operation_started_at = NULL WHERE id = ${input.requestId} AND operation_token = ${input.token}::uuid`;
            })
          )
          .pipe(Effect.catchTag("SqlError", Effect.die));
      });
      // Internal account operations also accept the verified HTTP principal so authority
      // can be rechecked at the durable operation claim, after the account lock.
      const authorizeClaim = (input: {
        billingAccountId: string;
        auth?: AuthContext;
      }) =>
        input.auth
          ? requireBillingAccountAuthority(
              input.auth,
              input.billingAccountId
            ).pipe(
              Effect.provideService(SqlClient.SqlClient, sql),
              Effect.asVoid,
              Effect.catchTag("ForbiddenError", () =>
                Effect.fail(
                  new ConflictError({
                    resource: "billing_account",
                    message:
                      "Your financial authority changed. Reload agency billing before continuing.",
                  })
                )
              )
            )
          : Effect.void;
      const startAccount = Effect.fn("CancellationService.startAccount")(
        function* (input: {
          billingAccountId: string;
          auth?: AuthContext;
          reason: CancellationReason;
          comment?: string;
        }) {
          if ((input.comment?.length ?? 0) > 1000) {
            return yield* new ConflictError({
              message: "Cancellation comment must be 1000 characters or fewer",
              resource: "cancellation_request",
            });
          }
          const account = yield* resolveBillingAccount({
            accountId: input.billingAccountId,
          }).pipe(Effect.provideService(SqlClient.SqlClient, sql));
          return yield* sql
            .withTransaction(
              Effect.gen(function* () {
                yield* lockBillingAccount(sql, input.billingAccountId);
                yield* authorizeClaim(input);
                yield* requireNoBillingOperation(sql, input.billingAccountId);
                const sub = yield* subscription(input.billingAccountId);
                const existing = (yield* activeRequest(
                  input.billingAccountId,
                  sub.providerSubscriptionId!
                ))[0];
                if (
                  existing &&
                  !["open", "offer_accepted"].includes(existing.status)
                ) {
                  return yield* view(input.billingAccountId);
                }
                if (!["active", "trialing"].includes(sub.status)) {
                  return yield* new ConflictError({
                    message:
                      "Only a current paid subscription can start cancellation",
                    resource: "subscription",
                  });
                }
                const reference = `${crypto.randomUUID()}${crypto.randomUUID()}`;
                const referenceHash = yield* hashReference(reference);
                const currentImpact = yield* impact(input.billingAccountId);
                const id =
                  existing?.id ?? `cancellation_${crypto.randomUUID()}`;
                yield* sql`INSERT INTO cancellation_requests (id, billing_account_id, billing_owner_user_id, provider_subscription_id, reason, comment, impact, reference_hash, reference_expires_at)
            VALUES (${id}, ${account.accountId}, ${account.ownerUserId}, ${sub.providerSubscriptionId}, ${input.reason}, ${input.comment ?? null}, ${JSON.stringify(currentImpact)}::jsonb, ${referenceHash}, now() + interval '24 hours')
            ON CONFLICT (id) DO UPDATE SET reason = EXCLUDED.reason, comment = EXCLUDED.comment, impact = EXCLUDED.impact, reference_hash = EXCLUDED.reference_hash, reference_expires_at = EXCLUDED.reference_expires_at, status = 'open'`;
                yield* notifications.refreshRecipients(
                  input.billingAccountId,
                  id
                );
                return yield* view(input.billingAccountId, reference);
              })
            )
            .pipe(Effect.catchTag("SqlError", Effect.die));
        }
      );
      const acceptOfferAccount = Effect.fn(
        "CancellationService.acceptOfferAccount"
      )(function* (input: {
        billingAccountId: string;
        auth?: AuthContext;
        requestId: string;
      }) {
        const claim = yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* lockBillingAccount(sql, input.billingAccountId);
              yield* authorizeClaim(input);
              yield* requireNoBillingOperation(sql, input.billingAccountId);
              const request = yield* requireRequest(
                input.billingAccountId,
                input.requestId
              );
              const sub = yield* requireCurrentSubscription(
                input.billingAccountId,
                request
              );
              if (
                request.saveOfferAccepted &&
                request.status === "offer_accepted"
              ) {
                return null;
              }
              if (
                request.status !== "open" ||
                !canGrantMonthlySave(
                  sub,
                  yield* alreadyUsedOffer(input.billingAccountId)
                )
              ) {
                return yield* new ConflictError({
                  message:
                    "This subscription is not eligible for the save offer",
                  resource: "cancellation_offer",
                });
              }
              const token = yield* claimBillingOperation(sql, {
                accountId: input.billingAccountId,
                requestId: input.requestId,
                operation: "offer",
              });
              const amount = Number(sub.recurringAmountMinor);
              yield* sql`UPDATE cancellation_requests SET save_offer_accepted = true, offer_amount_minor = ${amount}, offer_currency = ${sub.currency} WHERE id = ${input.requestId}`;
              return {
                token,
                amount,
                currency: sub.currency,
                customerId: sub.providerCustomerId,
              };
            })
          )
          .pipe(Effect.catchTag("SqlError", Effect.die));
        if (!claim) {
          return yield* view(input.billingAccountId);
        }
        yield* providerOperation({
          accountId: input.billingAccountId,
          requestId: input.requestId,
          token: claim.token,
          kind: "offer",
          effect: billingProvider.creditWallet({
            customerId: claim.customerId,
            amountMinor: claim.amount,
            currency: claim.currency,
            idempotencyKey: `retention:${input.requestId}`,
          }),
          finalize: () =>
            sql`UPDATE cancellation_requests SET status = 'offer_accepted' WHERE id = ${input.requestId}`.pipe(
              Effect.asVoid,
              Effect.orDie
            ),
        });
        return yield* view(input.billingAccountId);
      });
      const scheduleAccount = Effect.fn("CancellationService.scheduleAccount")(
        function* (input: {
          billingAccountId: string;
          auth?: AuthContext;
          requestId: string;
          confirmation: string;
        }) {
          if (input.confirmation !== CANCELLATION_CONFIRMATION) {
            return yield* new ConflictError({
              message: `Type ${CANCELLATION_CONFIRMATION} to confirm`,
              resource: "cancellation_request",
            });
          }
          const claim = yield* sql
            .withTransaction(
              Effect.gen(function* () {
                yield* lockBillingAccount(sql, input.billingAccountId);
                yield* authorizeClaim(input);
                yield* requireNoBillingOperation(sql, input.billingAccountId);
                const request = yield* requireRequest(
                  input.billingAccountId,
                  input.requestId
                );
                if (request.status === "scheduled") {
                  return null;
                }
                if (request.status !== "open") {
                  return yield* new ConflictError({
                    message: "The cancellation request cannot be scheduled now",
                    resource: "cancellation_request",
                  });
                }
                const sub = yield* requireCurrentSubscription(
                  input.billingAccountId,
                  request
                );
                if (!sub.currentPeriodEnd) {
                  return yield* new ConflictError({
                    message: "The subscription has no paid term end",
                    resource: "subscription",
                  });
                }
                const token = yield* claimBillingOperation(sql, {
                  accountId: input.billingAccountId,
                  requestId: input.requestId,
                  operation: "schedule",
                });
                const currentImpact = yield* impact(input.billingAccountId);
                yield* sql`UPDATE cancellation_requests SET impact = ${JSON.stringify(currentImpact)}::jsonb WHERE id = ${input.requestId}`;
                yield* notifications.refreshRecipients(
                  input.billingAccountId,
                  input.requestId
                );
                return { request, sub, token };
              })
            )
            .pipe(Effect.catchTag("SqlError", Effect.die));
          if (!claim) {
            return yield* view(input.billingAccountId);
          }
          const deletionAt = cancellationDeletionAt(
            claim.sub.currentPeriodEnd!
          );
          yield* providerOperation({
            accountId: input.billingAccountId,
            requestId: input.requestId,
            token: claim.token,
            kind: "schedule",
            effect: billingProvider.scheduleCancellation({
              subscriptionId: claim.sub.providerSubscriptionId!,
              reason: claim.request.reason,
              comment: claim.request.comment ?? undefined,
            }),
            finalize: (response) =>
              Effect.gen(function* () {
                const current = yield* subscription(input.billingAccountId);
                const effective = !["active", "trialing"].includes(
                  current.status
                );
                yield* sql`UPDATE cancellation_requests SET status = ${effective ? "effective" : "scheduled"}::cancellation_status, scheduled_for = ${claim.sub.currentPeriodEnd}, data_deletion_at = ${deletionAt}, provider_response = ${JSON.stringify(response)}::jsonb WHERE id = ${input.requestId}`.pipe(
                  Effect.orDie
                );
                yield* sql`UPDATE subscriptions SET cancel_at_period_end = true WHERE billing_account_id = ${input.billingAccountId}`.pipe(
                  Effect.orDie
                );
                yield* jobs.enqueue({
                  workspaceId: input.billingAccountId,
                  payload: {
                    _tag: "CancellationDeadline",
                    requestId: input.requestId,
                  },
                  runAt: new Date(),
                  idempotencyKey: `cancellation:${input.requestId}`,
                });
              }),
          });
          yield* notifications.notify({
            accountId: input.billingAccountId,
            requestId: input.requestId,
            messageType: "cancellation_scheduled",
            title: "Subscription cancellation scheduled",
            message:
              "The listed workspaces and their product data will be deleted unless this account subscription is restored before its recovery deadline.",
          });
          return yield* view(input.billingAccountId);
        }
      );
      const reactivateAccount = Effect.fn(
        "CancellationService.reactivateAccount"
      )(function* (input: {
        billingAccountId: string;
        auth?: AuthContext;
        requestId: string;
      }) {
        const claim = yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* lockBillingAccount(sql, input.billingAccountId);
              yield* authorizeClaim(input);
              yield* requireNoBillingOperation(sql, input.billingAccountId);
              const request = yield* requireRequest(
                input.billingAccountId,
                input.requestId
              );
              const sub = yield* requireCurrentSubscription(
                input.billingAccountId,
                request
              );
              if (
                request.status === "deleting" ||
                request.status === "deleted" ||
                (request.dataDeletionAt &&
                  request.dataDeletionAt.getTime() <=
                    DateTime.toEpochMillis(yield* DateTime.now))
              ) {
                return yield* new ConflictError({
                  message:
                    "The recovery window has ended. Deleted data cannot be restored.",
                  resource: "cancellation_request",
                });
              }
              if (
                request.status === "effective" ||
                request.status === "reactivated"
              ) {
                return null;
              }
              if (request.status !== "scheduled") {
                return yield* new ConflictError({
                  message:
                    "The cancellation request is not awaiting reactivation",
                  resource: "cancellation_request",
                });
              }
              const token = yield* claimBillingOperation(sql, {
                accountId: input.billingAccountId,
                requestId: input.requestId,
                operation: "reactivate",
              });
              return { token, subscriptionId: sub.providerSubscriptionId! };
            })
          )
          .pipe(Effect.catchTag("SqlError", Effect.die));
        if (claim) {
          yield* providerOperation({
            accountId: input.billingAccountId,
            requestId: input.requestId,
            token: claim.token,
            kind: "reactivate",
            effect: billingProvider.undoCancellation(claim.subscriptionId),
            finalize: () =>
              Effect.gen(function* () {
                yield* sql`UPDATE cancellation_requests SET status = 'reactivated', data_deletion_at = NULL WHERE id = ${input.requestId}`.pipe(
                  Effect.orDie
                );
                yield* sql`UPDATE subscriptions SET cancel_at_period_end = false WHERE billing_account_id = ${input.billingAccountId}`.pipe(
                  Effect.orDie
                );
              }),
          });
        }
        return yield* view(input.billingAccountId);
      });
      const abandonAccount = Effect.fn("CancellationService.abandonAccount")(
        function* (input: {
          billingAccountId: string;
          auth?: AuthContext;
          requestId: string;
        }) {
          return yield* sql
            .withTransaction(
              Effect.gen(function* () {
                yield* lockBillingAccount(sql, input.billingAccountId);
                yield* authorizeClaim(input);
                yield* requireNoBillingOperation(sql, input.billingAccountId);
                const request = yield* requireRequest(
                  input.billingAccountId,
                  input.requestId
                );
                yield* requireCurrentSubscription(
                  input.billingAccountId,
                  request
                );
                if (!["open", "call_booked"].includes(request.status)) {
                  return yield* new ConflictError({
                    message:
                      "Only an unfinished cancellation request can be abandoned",
                    resource: "cancellation_request",
                  });
                }
                yield* sql`UPDATE cancellation_requests SET status = 'abandoned' WHERE id = ${input.requestId}`;
                return yield* view(input.billingAccountId);
              })
            )
            .pipe(Effect.catchTag("SqlError", Effect.die));
        }
      );
      const handleCalendar = Effect.fn("CancellationService.handleCalendar")(
        function* (input: {
          event:
            | "BOOKING_CREATED"
            | "BOOKING_RESCHEDULED"
            | "BOOKING_CANCELLED";
          reference: string;
          bookingUid: string;
          bookingAt?: string;
          attendeeEmail?: string;
        }) {
          const referenceHash = yield* hashReference(input.reference);
          const requests = yield* sql<{
            id: string;
            billingAccountId: string;
          }>`SELECT id, billing_account_id FROM cancellation_requests WHERE reference_hash = ${referenceHash}`.pipe(
            Effect.orDie
          );
          if (!requests[0]) {
            return false;
          }
          const selected = requests[0];
          return yield* sql
            .withTransaction(
              Effect.gen(function* () {
                yield* lockBillingAccount(sql, selected.billingAccountId);
                const rows =
                  yield* sql`SELECT id FROM cancellation_requests WHERE id = ${selected.id} AND provider_operation IS NULL
            AND (${input.event} <> 'BOOKING_CREATED' OR reference_expires_at > now()) AND CASE
              WHEN ${input.event} = 'BOOKING_CREATED' THEN (status = 'open' AND calendar_booking_uid IS NULL) OR (status = 'call_booked' AND calendar_booking_uid = ${input.bookingUid})
              WHEN ${input.event} = 'BOOKING_RESCHEDULED' THEN status = 'call_booked' AND calendar_booking_uid = ${input.bookingUid}
              ELSE status = 'call_booked' AND calendar_booking_uid = ${input.bookingUid} END FOR UPDATE`;
                if (!rows[0]) {
                  return false;
                }
                if (input.event === "BOOKING_CANCELLED") {
                  yield* sql`UPDATE cancellation_requests SET status = 'open', calendar_booking_uid = NULL, calendar_booking_at = NULL, calendar_attendee_email = NULL WHERE id = ${selected.id}`;
                } else {
                  yield* sql`UPDATE cancellation_requests SET status = 'call_booked', calendar_booking_uid = ${input.bookingUid}, calendar_booking_at = ${input.bookingAt ? new Date(input.bookingAt) : new Date()}, calendar_attendee_email = ${input.attendeeEmail ?? null} WHERE id = ${selected.id}`;
                }
                return true;
              })
            )
            .pipe(Effect.orDie);
        }
      );
      const portalAccount = Effect.fn("CancellationService.portalAccount")(
        function* (accountId: string) {
          const sub = yield* subscription(accountId);
          if (!sub.providerCustomerId) {
            return yield* new NotFoundError({
              message: "Billing customer not found",
              resource: "billing_customer",
            });
          }
          return yield* billingProvider.portal(sub.providerCustomerId);
        }
      );
      const runRetention = makeAccountRetention(sql, r2, notifications, impact);
      const withPrincipal = <A, E>(
        auth: AuthContext,
        action: Effect.Effect<A, E>
      ) =>
        auth
          ? action
          : Effect.fail(
              new ConflictError({
                resource: "billing_account",
                message: "A verified financial principal is required",
              })
            );
      return CancellationService.of({
        getAccount: (billingAccountId, auth) =>
          withPrincipal(
            auth,
            authorizeClaim({ billingAccountId, auth }).pipe(
              Effect.andThen(view(billingAccountId))
            )
          ),
        portalAccount: (billingAccountId, auth) =>
          withPrincipal(
            auth,
            authorizeClaim({ billingAccountId, auth }).pipe(
              Effect.andThen(portalAccount(billingAccountId))
            )
          ),
        startAccount: (input) => withPrincipal(input.auth, startAccount(input)),
        acceptOfferAccount: (input) =>
          withPrincipal(input.auth, acceptOfferAccount(input)),
        scheduleAccount: (input) =>
          withPrincipal(input.auth, scheduleAccount(input)),
        reactivateAccount: (input) =>
          withPrincipal(input.auth, reactivateAccount(input)),
        abandonAccount: (input) =>
          withPrincipal(input.auth, abandonAccount(input)),
        handleCalendar,
        runRetention,
        get: Effect.fn("CancellationService.get")(function* (ownerId: string) {
          return yield* view(yield* personalAccount(ownerId));
        }),
        portal: Effect.fn("CancellationService.portal")(function* (
          ownerId: string
        ) {
          return yield* portalAccount(yield* personalAccount(ownerId));
        }),
        start: Effect.fn("CancellationService.start")(function* (input) {
          return yield* startAccount({
            ...input,
            billingAccountId: yield* personalAccount(input.billingOwnerUserId),
          });
        }),
        acceptOffer: Effect.fn("CancellationService.acceptOffer")(
          function* (input) {
            return yield* acceptOfferAccount({
              ...input,
              billingAccountId: yield* personalAccount(
                input.billingOwnerUserId
              ),
            });
          }
        ),
        schedule: Effect.fn("CancellationService.schedule")(function* (input) {
          return yield* scheduleAccount({
            ...input,
            billingAccountId: yield* personalAccount(input.billingOwnerUserId),
          });
        }),
        abandon: Effect.fn("CancellationService.abandon")(function* (input) {
          return yield* abandonAccount({
            ...input,
            billingAccountId: yield* personalAccount(input.billingOwnerUserId),
          });
        }),
        reactivate: Effect.fn("CancellationService.reactivate")(
          function* (input) {
            const accountId = yield* personalAccount(input.billingOwnerUserId);
            const result = yield* reactivateAccount({
              ...input,
              billingAccountId: accountId,
            });
            if (result.status !== "effective") {
              return result;
            }
            const sub = yield* subscription(accountId);
            if (!sub.providerCustomerId) {
              return yield* new ConflictError({
                message: "Billing customer not found",
                resource: "subscription",
              });
            }
            const recoveryUrl = yield* billingProvider.checkout({
              customerId: sub.providerCustomerId,
              billingOwnerUserId: input.billingOwnerUserId,
              plan: sub.plan.toUpperCase(),
              billingInterval: sub.billingInterval,
              currency: sub.currency,
              idempotencyKey: `recovery:${input.requestId}`,
            });
            return { ...result, recoveryUrl };
          }
        ),
      });
    })
  );
}
