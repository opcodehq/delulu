import { ForbiddenError, QuotaExceededError } from "@delulu/contracts";
import type { PooledQuotaResource } from "@delulu/core/domain/billing";
import type { BillingSubject } from "@delulu/core/domain/billing-account";
import { Context, Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { AuthConfig } from "./config";
import { EntitlementPolicy } from "./entitlements";
import {
  accountQuotaSnapshot,
  lockBillingAccount,
  lockRecordedBillingAccount,
  PooledQuotaReservations,
} from "./quota-reservations";
import { accountSubscriptionActive } from "./workspace-billing";

export type QuotaResource = Exclude<PooledQuotaResource, "transcriptionsUsed">;
export type ProductQuotaError = QuotaExceededError | ForbiddenError;
export interface QuotaCheck {
  readonly resource: QuotaResource;
  readonly workspaceId?: string;
  readonly billingOwnerUserId?: string;
  readonly currentOverride?: number;
}
export interface QuotaCharge {
  readonly workspaceId: string;
  readonly resource: QuotaResource;
  readonly idempotencyKey: string;
  readonly amount?: number;
}
export class QuotaGuard extends Context.Service<
  QuotaGuard,
  {
    readonly lock: (
      workspaceId: string
    ) => Effect.Effect<BillingSubject, ForbiddenError>;
    /** Cleanup only: also locks the recorded payer of a deleted workspace. */
    readonly lockForCleanup: (
      workspaceId: string
    ) => Effect.Effect<BillingSubject, ForbiddenError>;
    readonly requireActive: (
      workspaceId: string
    ) => Effect.Effect<void, ForbiddenError>;
    readonly refreshConnections: (
      workspaceId: string
    ) => Effect.Effect<void, ForbiddenError>;
    readonly ensure: (
      check: QuotaCheck
    ) => Effect.Effect<void, ProductQuotaError>;
    readonly charge: (
      input: QuotaCharge
    ) => Effect.Effect<void, ProductQuotaError>;
    readonly reserveUpload: (input: {
      readonly workspaceId: string;
      readonly sizeBytes: number;
      readonly idempotencyKey: string;
    }) => Effect.Effect<string | null, ProductQuotaError>;
    readonly commitUpload: (
      id: string | null
    ) => Effect.Effect<void, ProductQuotaError>;
    readonly releaseUpload: (
      id: string | null
    ) => Effect.Effect<void, ProductQuotaError>;
    readonly reserveMediaStorage: (input: {
      readonly workspaceId?: string;
      readonly billingOwnerUserId?: string;
      readonly delta: number;
      readonly idempotencyKey?: string;
    }) => Effect.Effect<void, ProductQuotaError>;
  }
>()("@delulu/services/QuotaGuard") {
  static readonly layer = Layer.effect(
    QuotaGuard,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const config = yield* AuthConfig;
      const entitlements = yield* EntitlementPolicy;
      const reservations = yield* PooledQuotaReservations;
      const denied = (
        resource: string,
        message: string,
        limit = 0,
        current = 0
      ) =>
        new QuotaExceededError({
          message,
          resource,
          limit,
          current,
          upgradeUrl: `${config.appBaseUrl}/billing`,
        });
      const managedCapacity = () =>
        new ForbiddenError({
          message:
            "This workspace's managed capacity is unavailable. Contact your agency administrator.",
        });
      const lock = (workspaceId: string) =>
        lockBillingAccount({ workspaceId }).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.mapError(
            (error) => new ForbiddenError({ message: error.message })
          )
        );
      const lockForCleanup = (workspaceId: string) =>
        lockRecordedBillingAccount(workspaceId).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.mapError(
            (error) => new ForbiddenError({ message: error.message })
          )
        );
      const requireActive = Effect.fn("QuotaGuard.requireActive")(function* (
        workspaceId: string
      ) {
        const account = yield* lock(workspaceId);
        if (
          !(
            (yield* entitlements.isCommunity) ||
            (yield* accountSubscriptionActive(account.accountId).pipe(
              Effect.provideService(SqlClient.SqlClient, sql)
            ))
          )
        ) {
          return yield* account.kind === "agency"
            ? managedCapacity()
            : new ForbiddenError({
                message: "An active subscription is required",
              });
        }
      });
      const refreshConnections = Effect.fn("QuotaGuard.refreshConnections")(
        function* (workspaceId: string) {
          const account = yield* lock(workspaceId);
          yield* sql`UPDATE subscriptions SET social_accounts = (
        (SELECT count(*) FROM active_connections c JOIN workspaces w ON w.id = c.workspace_id WHERE w.billing_account_id = ${account.accountId} AND w.deleted_at IS NULL) +
        (SELECT count(*) FROM cms_connections c JOIN workspaces w ON w.id = c.workspace_id WHERE w.billing_account_id = ${account.accountId} AND w.deleted_at IS NULL AND c.disconnected_at IS NULL) +
        (SELECT count(*) FROM active_channel_destinations d JOIN workspaces w ON w.id = d.workspace_id WHERE w.billing_account_id = ${account.accountId} AND w.deleted_at IS NULL)
      ) WHERE billing_account_id = ${account.accountId}`.pipe(Effect.orDie);
        }
      );
      const ensure = Effect.fn("QuotaGuard.ensure")(function* (
        check: QuotaCheck
      ) {
        if (yield* entitlements.isCommunity) {
          return;
        }
        const lookup = check.workspaceId
          ? { workspaceId: check.workspaceId }
          : check.billingOwnerUserId
            ? { ownerUserId: check.billingOwnerUserId }
            : null;
        if (!lookup) {
          return yield* denied(
            check.resource,
            "A workspace is required for quota admission"
          );
        }
        return yield* sql
          .withTransaction(
            Effect.gen(function* () {
              const snapshot = yield* accountQuotaSnapshot({
                lookup,
                resource: check.resource,
                billingOwnerUserId: check.billingOwnerUserId,
              });
              const current =
                Math.max(snapshot.current, check.currentOverride ?? 0) +
                snapshot.pending;
              if (snapshot.limit !== -1 && current >= snapshot.limit) {
                return yield* snapshot.account.kind === "agency"
                  ? managedCapacity()
                  : denied(
                      check.resource,
                      `Quota exceeded for ${check.resource}`,
                      snapshot.limit,
                      current
                    );
              }
            })
          )
          .pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
            Effect.catchTag("SqlError", Effect.die),
            Effect.catchTag("BillingStateError", () =>
              Effect.fail(
                new ForbiddenError({
                  message: "Workspace capacity is unavailable",
                })
              )
            )
          );
      });
      const charge = Effect.fn("QuotaGuard.charge")(function* (
        input: QuotaCharge
      ) {
        if (yield* entitlements.isCommunity) {
          return;
        }
        const amount = input.amount ?? 1;
        if (amount === 0) {
          return;
        }
        return yield* sql
          .withTransaction(
            Effect.gen(function* () {
              const account = yield* lock(input.workspaceId);
              const reservation = yield* reservations
                .reserve({
                  id: crypto.randomUUID(),
                  workspaceId: input.workspaceId,
                  resource: input.resource,
                  amount,
                  idempotencyKey: input.idempotencyKey,
                  scheduleExpiry: false,
                })
                .pipe(
                  Effect.catchTag("QuotaExceededError", (error) =>
                    Effect.fail(
                      account.kind === "agency" ? managedCapacity() : error
                    )
                  ),
                  Effect.catchTag("BillingStateError", (error) =>
                    Effect.fail(
                      account.kind === "agency"
                        ? managedCapacity()
                        : new ForbiddenError({ message: error.message })
                    )
                  )
                );
              yield* reservations
                .commit(reservation.id)
                .pipe(
                  Effect.mapError(
                    (error) => new ForbiddenError({ message: error.message })
                  )
                );
            })
          )
          .pipe(Effect.catchTag("SqlError", Effect.die));
      });
      const reserveMediaStorage = Effect.fn("QuotaGuard.reserveMediaStorage")(
        function* (input: {
          readonly workspaceId?: string;
          readonly billingOwnerUserId?: string;
          readonly delta: number;
          readonly idempotencyKey?: string;
        }) {
          if (yield* entitlements.isCommunity) {
            return;
          }
          if (!Number.isSafeInteger(input.delta)) {
            return yield* denied(
              "mediaStorageBytes",
              "Storage size must be a safe integer"
            );
          }
          if (input.delta === 0) {
            return;
          }
          const lookup = input.workspaceId
            ? { workspaceId: input.workspaceId }
            : input.billingOwnerUserId
              ? { ownerUserId: input.billingOwnerUserId }
              : null;
          if (!lookup) {
            return yield* denied(
              "mediaStorageBytes",
              "A workspace is required for storage accounting"
            );
          }
          return yield* sql
            .withTransaction(
              Effect.gen(function* () {
                const account = yield* lockBillingAccount(lookup);
                if (
                  input.billingOwnerUserId !== undefined &&
                  (account.kind !== "personal" ||
                    account.ownerUserId !== input.billingOwnerUserId)
                ) {
                  return yield* denied(
                    "mediaStorageBytes",
                    "The supplied payer does not own this workspace"
                  );
                }
                if (input.delta < 0) {
                  yield* sql`UPDATE subscriptions SET media_storage_bytes = GREATEST(0, media_storage_bytes + ${input.delta}) WHERE billing_account_id = ${account.accountId}`;
                  return;
                }
                if (!input.workspaceId) {
                  return yield* denied(
                    "mediaStorageBytes",
                    "A workspace is required to admit storage"
                  );
                }
                yield* charge({
                  workspaceId: input.workspaceId,
                  resource: "mediaStorageBytes",
                  amount: input.delta,
                  idempotencyKey: input.idempotencyKey ?? crypto.randomUUID(),
                });
              })
            )
            .pipe(
              Effect.provideService(SqlClient.SqlClient, sql),
              Effect.catchTag("SqlError", Effect.die),
              Effect.catchTag("BillingStateError", (error) =>
                Effect.fail(denied("mediaStorageBytes", error.message))
              )
            );
        }
      );
      const reserveUpload = Effect.fn("QuotaGuard.reserveUpload")(
        function* (input: {
          readonly workspaceId: string;
          readonly sizeBytes: number;
          readonly idempotencyKey: string;
        }) {
          if (yield* entitlements.isCommunity) {
            return null;
          }
          if (input.sizeBytes === 0) {
            yield* requireActive(input.workspaceId);
            return null;
          }
          const account = yield* lock(input.workspaceId);
          const reservation = yield* reservations
            .reserve({
              id: crypto.randomUUID(),
              workspaceId: input.workspaceId,
              resource: "mediaStorageBytes",
              amount: input.sizeBytes,
              idempotencyKey: input.idempotencyKey,
              holdUntilSettled: true,
              scheduleExpiry: false,
            })
            .pipe(
              Effect.catchTag("QuotaExceededError", (error) =>
                Effect.fail(
                  account.kind === "agency" ? managedCapacity() : error
                )
              ),
              Effect.catchTag("BillingStateError", (error) =>
                Effect.fail(
                  account.kind === "agency"
                    ? managedCapacity()
                    : new ForbiddenError({ message: error.message })
                )
              )
            );
          return reservation.id;
        }
      );
      const commitUpload = (id: string | null) =>
        id === null
          ? Effect.void
          : reservations
              .commit(id)
              .pipe(
                Effect.mapError(
                  (error) => new ForbiddenError({ message: error.message })
                )
              );
      const releaseUpload = (id: string | null) =>
        id === null
          ? Effect.void
          : reservations
              .release(id)
              .pipe(
                Effect.catchTag("BillingStateError", (error) =>
                  error.reason === "reservation_committed"
                    ? Effect.void
                    : Effect.fail(
                        new ForbiddenError({ message: error.message })
                      )
                )
              );
      return QuotaGuard.of({
        lock,
        lockForCleanup,
        requireActive,
        refreshConnections,
        ensure,
        charge,
        reserveUpload,
        commitUpload,
        releaseUpload,
        reserveMediaStorage,
      });
    })
  );
}
