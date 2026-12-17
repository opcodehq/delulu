import { QuotaExceededError } from "@delulu/contracts";
import {
  BillingStateError,
  type PooledQuotaResource,
} from "@delulu/core/domain/billing";
import { getPlanLimits } from "@delulu/payments/plans";
import { Context, DateTime, Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { AuthConfig } from "./config";
import { JobService } from "./jobs";
import {
  accountSubscriptionActive,
  type BillingAccountLookup,
  resolveBillingAccount,
} from "./workspace-billing";

export const quotaStateError = (message: string, reason: string) =>
  new BillingStateError({ message, reason, retryable: false });
export const lockBillingAccount = Effect.fn("lockBillingAccount")(function* (
  lookup: BillingAccountLookup
) {
  const sql = yield* SqlClient.SqlClient;
  const account = yield* resolveBillingAccount(lookup).pipe(
    Effect.mapError(() =>
      quotaStateError("Billing account not found", "account_missing")
    )
  );
  yield* sql`SELECT id FROM billing_accounts WHERE id = ${account.accountId} FOR UPDATE`.pipe(
    Effect.orDie
  );
  if ("workspaceId" in lookup) {
    const rows = yield* sql<{
      billingAccountId: string;
    }>`SELECT billing_account_id FROM workspaces WHERE id = ${lookup.workspaceId} AND deleted_at IS NULL FOR SHARE`.pipe(
      Effect.orDie
    );
    if (rows[0]?.billingAccountId !== account.accountId) {
      return yield* quotaStateError(
        "Workspace billing ownership changed. Retry the request.",
        "account_changed"
      );
    }
  }
  return account;
});
/**
 * Cleanup only: lock the payer recorded on the workspace even after soft
 * deletion, so holds charged to it can still be released. Admission paths
 * must keep using lockBillingAccount, which rejects deleted workspaces.
 */
export const lockRecordedBillingAccount = Effect.fn(
  "lockRecordedBillingAccount"
)(function* (workspaceId: string) {
  const sql = yield* SqlClient.SqlClient;
  const recorded = yield* sql<{
    billingAccountId: string;
  }>`SELECT billing_account_id FROM workspaces WHERE id = ${workspaceId}`.pipe(
    Effect.orDie
  );
  if (!recorded[0]) {
    return yield* quotaStateError(
      "Billing account not found",
      "account_missing"
    );
  }
  const account = yield* lockBillingAccount({
    accountId: recorded[0].billingAccountId,
  });
  const rows = yield* sql<{
    billingAccountId: string;
  }>`SELECT billing_account_id FROM workspaces WHERE id = ${workspaceId} FOR SHARE`.pipe(
    Effect.orDie
  );
  if (rows[0]?.billingAccountId !== account.accountId) {
    return yield* quotaStateError(
      "Workspace billing ownership changed. Retry the request.",
      "account_changed"
    );
  }
  return account;
});
const limitFor = (plan: string, resource: PooledQuotaResource) => {
  const limits = getPlanLimits(plan);
  switch (resource) {
    case "socialAccounts":
      return limits.socialAccounts;
    case "monthlyPosts":
      return limits.monthlyPosts;
    case "mediaStorageBytes":
      return limits.mediaStorageBytes;
    case "apiRequestsPerMonth":
      return limits.apiRequestsPerMonth;
    case "dmsSent":
      return limits.dmsPerMonth === -1
        ? -1
        : Math.ceil(limits.dmsPerMonth * 1.1);
    case "transcriptionsUsed":
      return -1;
    default: {
      const unsupported: never = resource;
      throw new Error(`Unsupported quota resource: ${unsupported}`);
    }
  }
};
interface SubscriptionRow {
  plan: string;
  status: string;
  currentPeriodStart: Date | null;
  dmsSentPeriodStart: Date | null;
  socialAccounts: string | number;
  monthlyPosts: string | number;
  mediaStorageBytes: string | number;
  apiRequestsPerMonth: string | number;
  dmsSent: string | number;
  transcriptionsUsed: string | number;
}
interface ReservationRow {
  id: string;
  billingAccountId: string;
  workspaceId: string;
  resource: PooledQuotaResource;
  amount: string | number;
  status: QuotaReservation["status"];
  expiresAt: Date;
  billingPeriodStart: Date | null;
  holdUntilSettled: boolean;
}
export interface QuotaReservation {
  readonly id: string;
  readonly resource: PooledQuotaResource;
  readonly amount: number;
  readonly status: "pending" | "committed" | "released" | "expired";
  readonly expiresAt: string;
}
export interface ReserveQuotaInput {
  readonly id: string;
  readonly workspaceId: string;
  /** Compatibility only: the supplied personal payer must match workspace ownership. */
  readonly billingOwnerUserId?: string;
  readonly resource: PooledQuotaResource;
  readonly amount: number;
  readonly idempotencyKey: string;
  readonly ttlSeconds?: number;
  readonly holdUntilSettled?: boolean;
  readonly scheduleExpiry?: boolean;
}
const view = (row: ReservationRow): QuotaReservation => ({
  id: row.id,
  resource: row.resource,
  amount: Number(row.amount),
  status: row.status,
  expiresAt: row.expiresAt.toISOString(),
});

/** Stored bytes of live workspaces, matching every other pooled quota count. */
export const accountStorageBytes = Effect.fn("accountStorageBytes")(function* (
  accountId: string
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ amount: string }>`SELECT (
    (SELECT COALESCE(sum(m.size_bytes),0) FROM media m JOIN workspaces w ON w.id = m.workspace_id WHERE w.billing_account_id = ${accountId} AND w.deleted_at IS NULL AND m.storage_charge_released_at IS NULL) +
    (SELECT COALESCE(sum(v.size_bytes),0) FROM workspace_file_versions v JOIN workspace_files f ON f.id = v.file_id JOIN workspaces w ON w.id = f.workspace_id WHERE w.billing_account_id = ${accountId} AND w.deleted_at IS NULL AND f.current_version_id IS NOT NULL AND f.deleted_at IS NULL)
  )::text AS amount`.pipe(Effect.orDie);
  return Number(rows[0]?.amount ?? 0);
});
export const refreshAccountStorageUsage = Effect.fn(
  "refreshAccountStorageUsage"
)(function* (accountId: string) {
  const sql = yield* SqlClient.SqlClient;
  yield* lockBillingAccount({ accountId });
  const size = yield* accountStorageBytes(accountId);
  yield* sql`UPDATE subscriptions SET media_storage_bytes = ${size} WHERE billing_account_id = ${accountId}`.pipe(
    Effect.orDie
  );
});
const sourceUsage = Effect.fn("quotaSourceUsage")(function* (
  accountId: string,
  resource: PooledQuotaResource,
  period: Date | null
) {
  const sql = yield* SqlClient.SqlClient;
  if (resource === "mediaStorageBytes") {
    return yield* accountStorageBytes(accountId);
  }
  if (resource === "socialAccounts") {
    const rows = yield* sql<{
      amount: string;
    }>`SELECT ((SELECT count(*) FROM active_connections c JOIN workspaces w ON w.id=c.workspace_id WHERE w.billing_account_id=${accountId} AND w.deleted_at IS NULL) + (SELECT count(*) FROM cms_connections c JOIN workspaces w ON w.id=c.workspace_id WHERE w.billing_account_id=${accountId} AND w.deleted_at IS NULL AND c.disconnected_at IS NULL) + (SELECT count(*) FROM active_channel_destinations d JOIN workspaces w ON w.id=d.workspace_id WHERE w.billing_account_id=${accountId} AND w.deleted_at IS NULL))::text AS amount`.pipe(
      Effect.orDie
    );
    return Number(rows[0]?.amount ?? 0);
  }
  if (resource === "monthlyPosts") {
    const rows = yield* sql<{
      amount: string;
    }>`SELECT ((SELECT count(*) FROM posts p JOIN workspaces w ON w.id=p.workspace_id WHERE w.billing_account_id=${accountId} AND w.deleted_at IS NULL AND p.deleted_at IS NULL AND p.created_at >= COALESCE(${period}::timestamptz,date_trunc('month',now()))) + (SELECT count(*) FROM articles p JOIN workspaces w ON w.id=p.workspace_id WHERE w.billing_account_id=${accountId} AND w.deleted_at IS NULL AND p.created_at >= COALESCE(${period}::timestamptz,date_trunc('month',now()))) + (SELECT count(*) FROM channel_messages p JOIN workspaces w ON w.id=p.workspace_id WHERE w.billing_account_id=${accountId} AND w.deleted_at IS NULL AND p.created_at >= COALESCE(${period}::timestamptz,date_trunc('month',now()))))::text AS amount`.pipe(
      Effect.orDie
    );
    return Number(rows[0]?.amount ?? 0);
  }
  return 0;
});

/** Admission reads and writes share the account lock, including legacy callers. */
export const accountQuotaSnapshot = Effect.fn("accountQuotaSnapshot")(
  function* (input: {
    readonly lookup: BillingAccountLookup;
    readonly resource: PooledQuotaResource;
    readonly billingOwnerUserId?: string;
  }) {
    const sql = yield* SqlClient.SqlClient;
    const account = yield* lockBillingAccount(input.lookup);
    if (
      input.billingOwnerUserId !== undefined &&
      (account.kind !== "personal" ||
        account.ownerUserId !== input.billingOwnerUserId)
    ) {
      return yield* quotaStateError(
        "The supplied payer does not own this workspace",
        "account_mismatch"
      );
    }
    const subscriptions =
      yield* sql<SubscriptionRow>`SELECT plan, status, current_period_start, dms_sent_period_start, social_accounts, monthly_posts, media_storage_bytes, api_requests_per_month, dms_sent, transcriptions_used FROM subscriptions WHERE billing_account_id = ${account.accountId} FOR UPDATE`.pipe(
        Effect.orDie
      );
    const subscription = subscriptions[0];
    const cancellations = yield* sql<{
      stopped: boolean;
    }>`SELECT EXISTS(SELECT 1 FROM cancellation_requests c JOIN subscriptions s ON s.billing_account_id=c.billing_account_id WHERE c.billing_account_id = ${account.accountId} AND c.status IN ('effective','deleting','deleted') AND (c.status='deleting' OR c.provider_subscription_id=s.provider_subscription_id)) AS stopped`.pipe(
      Effect.orDie
    );
    const paid = yield* accountSubscriptionActive(account.accountId);
    const freeSetup =
      input.resource === "socialAccounts" &&
      account.kind === "personal" &&
      !cancellations[0]?.stopped;
    if (!(paid || freeSetup)) {
      return yield* quotaStateError(
        "An active subscription is required",
        "subscription_inactive"
      );
    }
    const clock = yield* sql<{
      month: Date;
    }>`SELECT date_trunc('month', now()) AS month`.pipe(Effect.orDie);
    const month = clock[0]!.month;
    const period =
      input.resource === "dmsSent"
        ? month
        : (subscription?.currentPeriodStart ?? month);
    if (
      input.resource === "dmsSent" &&
      subscription &&
      (subscription.dmsSentPeriodStart === null ||
        subscription.dmsSentPeriodStart.getTime() < month.getTime())
    ) {
      yield* sql`UPDATE subscriptions SET dms_sent = 0, dms_skipped = 0, dms_reserved = 0, dms_sent_period_start = ${month} WHERE billing_account_id = ${account.accountId}`.pipe(
        Effect.orDie
      );
      subscription.dmsSent = 0;
    }
    const actual = yield* sourceUsage(
      account.accountId,
      input.resource,
      period
    );
    const current =
      input.resource === "socialAccounts"
        ? actual
        : Math.max(actual, Number(subscription?.[input.resource] ?? 0));
    yield* sql`UPDATE quota_reservations SET status = 'expired' WHERE billing_account_id = ${account.accountId} AND status = 'pending' AND NOT hold_until_settled AND expires_at <= now()`.pipe(
      Effect.orDie
    );
    const pending = yield* sql<{
      amount: string;
    }>`SELECT COALESCE(sum(amount),0)::text AS amount FROM quota_reservations WHERE billing_account_id = ${account.accountId} AND resource = ${input.resource} AND status = 'pending' AND (hold_until_settled OR expires_at > now()) AND (resource IN ('socialAccounts','mediaStorageBytes') OR billing_period_start IS NOT DISTINCT FROM ${period}::timestamptz OR (billing_period_start IS NULL AND created_at >= ${period}))`.pipe(
      Effect.orDie
    );
    const legacyDm =
      input.resource === "dmsSent"
        ? yield* sql<{
            count: string;
          }>`SELECT count(*)::text AS count FROM automation_dm_dispatches d JOIN automations a ON a.id=d.automation_id JOIN connections c ON c.id=a.connection_id JOIN workspaces w ON w.id=c.workspace_id WHERE w.billing_account_id=${account.accountId} AND d.status='reserved' AND d.quota_reservation_id IS NULL AND d.created_at >= ${period}`.pipe(
            Effect.orDie
          )
        : [];
    return {
      account,
      period,
      current,
      pending:
        Number(pending[0]?.amount ?? 0) + Number(legacyDm[0]?.count ?? 0),
      limit: limitFor(paid ? subscription!.plan : "FREE", input.resource),
      subscription,
    };
  }
);

export class PooledQuotaReservations extends Context.Service<
  PooledQuotaReservations,
  {
    readonly reserve: (
      input: ReserveQuotaInput
    ) => Effect.Effect<
      QuotaReservation,
      QuotaExceededError | BillingStateError
    >;
    readonly commit: (id: string) => Effect.Effect<void, BillingStateError>;
    readonly release: (id: string) => Effect.Effect<void, BillingStateError>;
  }
>()("@delulu/services/PooledQuotaReservations") {
  static readonly layer = Layer.effect(
    PooledQuotaReservations,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const config = yield* AuthConfig;
      const jobs = yield* JobService;
      const reserve = Effect.fn("PooledQuotaReservations.reserve")(function* (
        input: ReserveQuotaInput
      ) {
        const ttl = input.ttlSeconds ?? 300;
        if (
          !Number.isSafeInteger(input.amount) ||
          input.amount <= 0 ||
          !Number.isSafeInteger(ttl) ||
          ttl <= 0 ||
          ttl > 86_400 ||
          !input.idempotencyKey ||
          input.idempotencyKey.length > 250
        ) {
          return yield* quotaStateError(
            "Reservation amount, lifetime or request key is invalid",
            "invalid_reservation"
          );
        }
        return yield* sql
          .withTransaction(
            Effect.gen(function* () {
              const account = yield* lockBillingAccount({
                workspaceId: input.workspaceId,
              });
              if (
                input.billingOwnerUserId !== undefined &&
                (account.kind !== "personal" ||
                  account.ownerUserId !== input.billingOwnerUserId)
              ) {
                return yield* quotaStateError(
                  "The supplied payer does not own this workspace",
                  "account_mismatch"
                );
              }
              const existing =
                yield* sql<ReservationRow>`SELECT * FROM quota_reservations WHERE billing_account_id = ${account.accountId} AND idempotency_key = ${input.idempotencyKey}`;
              const prior = existing[0];
              if (prior) {
                if (
                  prior.workspaceId !== input.workspaceId ||
                  prior.resource !== input.resource ||
                  Number(prior.amount) !== input.amount ||
                  prior.holdUntilSettled !== (input.holdUntilSettled ?? false)
                ) {
                  return yield* quotaStateError(
                    "This quota request was already used with a different workspace or payload",
                    "idempotency_conflict"
                  );
                }
                if (
                  (prior.status !== "pending" &&
                    prior.status !== "committed") ||
                  (prior.status === "pending" &&
                    !prior.holdUntilSettled &&
                    prior.expiresAt.getTime() <=
                      DateTime.toEpochMillis(yield* DateTime.now))
                ) {
                  return yield* quotaStateError(
                    "This reservation is closed. Use a new request key.",
                    "reservation_closed"
                  );
                }
                return view(prior);
              }
              const snapshot = yield* accountQuotaSnapshot({
                lookup: { workspaceId: input.workspaceId },
                resource: input.resource,
              });
              const requested =
                snapshot.current + snapshot.pending + input.amount;
              if (snapshot.limit !== -1 && requested > snapshot.limit) {
                return yield* new QuotaExceededError({
                  message: `Quota exceeded for ${input.resource}`,
                  resource: input.resource,
                  limit: snapshot.limit,
                  current: requested,
                  upgradeUrl: `${config.appBaseUrl}/billing`,
                });
              }
              const expiresAt = DateTime.toDateUtc(
                DateTime.add(yield* DateTime.now, { seconds: ttl })
              );
              const rows =
                yield* sql<ReservationRow>`INSERT INTO quota_reservations (id, workspace_id, billing_account_id, billing_owner_user_id, resource, amount, idempotency_key, expires_at, billing_period_start, hold_until_settled) VALUES (${input.id}, ${input.workspaceId}, ${account.accountId}, ${account.ownerUserId}, ${input.resource}, ${input.amount}, ${input.idempotencyKey}, ${expiresAt}, ${snapshot.period}, ${input.holdUntilSettled ?? false}) RETURNING *`;
              if (input.scheduleExpiry !== false && !input.holdUntilSettled) {
                yield* jobs.enqueue({
                  workspaceId: input.workspaceId,
                  payload: {
                    _tag: "ExpireReservation",
                    reservationId: input.id,
                  },
                  runAt: expiresAt,
                  idempotencyKey: `expire-reservation:${input.id}`,
                });
              }
              return view(rows[0]!);
            })
          )
          .pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
            Effect.catchTag("SqlError", Effect.die)
          );
      });
      const withReservation = <A, E>(
        id: string,
        operation: (
          row: ReservationRow
        ) => Effect.Effect<A, E, SqlClient.SqlClient>
      ) =>
        sql
          .withTransaction(
            Effect.gen(function* () {
              const subjects = yield* sql<{
                billingAccountId: string;
              }>`SELECT billing_account_id FROM quota_reservations WHERE id = ${id}`;
              if (!subjects[0]) {
                return yield* quotaStateError(
                  "Reservation not found",
                  "reservation_missing"
                );
              }
              yield* lockBillingAccount({
                accountId: subjects[0].billingAccountId,
              });
              const rows =
                yield* sql<ReservationRow>`SELECT * FROM quota_reservations WHERE id = ${id} FOR UPDATE`;
              if (!rows[0]) {
                return yield* quotaStateError(
                  "Reservation not found",
                  "reservation_missing"
                );
              }
              return yield* operation(rows[0]);
            })
          )
          .pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
            Effect.catchTag("SqlError", Effect.die)
          );
      const commit = Effect.fn("PooledQuotaReservations.commit")((id: string) =>
        withReservation(
          id,
          Effect.fnUntraced(function* (row) {
            if (row.status === "committed") {
              return;
            }
            if (
              row.status !== "pending" ||
              (!row.holdUntilSettled &&
                row.expiresAt.getTime() <=
                  DateTime.toEpochMillis(yield* DateTime.now))
            ) {
              return yield* quotaStateError(
                "Reservation is no longer pending",
                "reservation_closed"
              );
            }
            const samePeriod =
              row.resource === "socialAccounts" ||
              row.resource === "mediaStorageBytes" ||
              (yield* sql<{
                valid: boolean;
              }>`SELECT CASE WHEN ${row.billingPeriodStart}::timestamptz IS NULL THEN EXISTS(SELECT 1 FROM quota_reservations r WHERE r.id = ${id} AND r.created_at >= CASE WHEN ${row.resource} = 'dmsSent' THEN date_trunc('month',now()) ELSE COALESCE(current_period_start,date_trunc('month',now())) END) ELSE ${row.billingPeriodStart}::timestamptz IS NOT DISTINCT FROM date_trunc('milliseconds', CASE WHEN ${row.resource} = 'dmsSent' THEN date_trunc('month',now()) ELSE COALESCE(current_period_start,date_trunc('month',now())) END) END AS valid FROM subscriptions WHERE billing_account_id = ${row.billingAccountId}`)[0]
                ?.valid === true;
            if (samePeriod) {
              const baseline = yield* sourceUsage(
                row.billingAccountId,
                row.resource,
                row.billingPeriodStart
              );
              yield* sql`UPDATE subscriptions SET
          social_accounts = CASE WHEN ${row.resource} = 'socialAccounts' THEN ${baseline} + ${row.amount} ELSE social_accounts END,
          monthly_posts = CASE WHEN ${row.resource} = 'monthlyPosts' THEN GREATEST(monthly_posts, ${baseline}) + ${row.amount} ELSE monthly_posts END,
          media_storage_bytes = CASE WHEN ${row.resource} = 'mediaStorageBytes' THEN GREATEST(media_storage_bytes, ${baseline}) + ${row.amount} ELSE media_storage_bytes END,
          api_requests_per_month = api_requests_per_month + CASE WHEN ${row.resource} = 'apiRequestsPerMonth' THEN ${row.amount} ELSE 0 END,
          dms_sent = dms_sent + CASE WHEN ${row.resource} = 'dmsSent' THEN ${row.amount} ELSE 0 END,
          transcriptions_used = transcriptions_used + CASE WHEN ${row.resource} = 'transcriptionsUsed' THEN ${row.amount} ELSE 0 END WHERE billing_account_id = ${row.billingAccountId}`;
            }
            yield* sql`UPDATE quota_reservations SET status = 'committed', committed_at = now() WHERE id = ${id}`;
          })
        )
      );
      const release = Effect.fn("PooledQuotaReservations.release")(
        (id: string) =>
          withReservation(
            id,
            Effect.fnUntraced(function* (row) {
              if (row.status === "released" || row.status === "expired") {
                return;
              }
              if (row.status !== "pending") {
                return yield* quotaStateError(
                  "Committed usage cannot be released",
                  "reservation_committed"
                );
              }
              yield* sql`UPDATE quota_reservations SET status = 'released', released_at = now() WHERE id = ${id}`;
            })
          )
      );
      return PooledQuotaReservations.of({ reserve, commit, release });
    })
  );
}
