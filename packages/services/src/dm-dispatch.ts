import type { AutomationButton, AutomationId } from "@delulu/core";
import { Context, Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { EntitlementPolicy } from "./entitlements";
import { QuotaGuard } from "./quota";
import { PooledQuotaReservations } from "./quota-reservations";
import {
  canonicalRequestJson,
  requestFingerprint,
} from "./request-fingerprint";

export class ProviderDmError extends Schema.TaggedError<ProviderDmError>()(
  "ProviderDmError",
  {
    message: Schema.String,
    retryable: Schema.Boolean,
    deliveryState: Schema.Literals(["not_sent", "unknown"]),
  }
) {}
export class DmDispatchError extends Schema.TaggedError<DmDispatchError>()(
  "DmDispatchError",
  { message: Schema.String, retryable: Schema.Boolean }
) {}

export interface ProviderDmInput {
  readonly connectionId: string;
  readonly recipientId: string;
  /**
   * The triggering comment ID used for Instagram's first private reply.
   * Normal conversation messages continue to address the Instagram-scoped
   * user ID in recipientId.
   */
  readonly recipientCommentId?: string;
  readonly message: string;
  readonly buttons: readonly AutomationButton[];
}
export interface ProviderDmRequest extends ProviderDmInput {
  /** Providers must use this key to make a reclaimed reservation safe to retry. */
  readonly idempotencyKey: string;
}
export class ProviderDmService extends Context.Service<
  ProviderDmService,
  {
    readonly send: (
      input: ProviderDmRequest
    ) => Effect.Effect<{ readonly messageId: string }, ProviderDmError>;
  }
>()("@delulu/services/ProviderDmService") {}

export interface SendDmOnceInput extends ProviderDmInput {
  readonly provider: "meta";
  readonly eventId: string;
  readonly automationId: AutomationId;
  readonly stepId: string;
}
export type SendDmOnceResult =
  | { readonly _tag: "Sent"; readonly messageId: string }
  | { readonly _tag: "Skipped"; readonly reason: "quota" }
  | { readonly _tag: "Duplicate" };

type Reservation =
  | {
      readonly _tag: "Reserved";
      readonly accountId: string;
      readonly reservationId: string | null;
    }
  | { readonly _tag: "Skipped" }
  | { readonly _tag: "Duplicate" };

export const dmSoftLimit = (planLimit: number): number =>
  planLimit === -1 ? -1 : Math.ceil(planLimit * 1.1);

export class DmDispatchService extends Context.Service<
  DmDispatchService,
  {
    readonly sendOnce: (
      input: SendDmOnceInput
    ) => Effect.Effect<SendDmOnceResult, DmDispatchError | ProviderDmError>;
  }
>()("@delulu/services/DmDispatchService") {
  static readonly layer = Layer.effect(
    DmDispatchService,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const provider = yield* ProviderDmService;
      const entitlements = yield* EntitlementPolicy;
      const quota = yield* QuotaGuard;
      const reservations = yield* PooledQuotaReservations;
      const persistenceError = (message = "Unable to reserve DM delivery") =>
        new DmDispatchError({ message, retryable: true });
      const refreshReserved = (
        accountId: string
      ) => sql`UPDATE subscriptions SET dms_reserved = (
      SELECT COALESCE(sum(amount),0) FROM quota_reservations WHERE billing_account_id = ${accountId} AND resource = 'dmsSent' AND status = 'pending' AND (hold_until_settled OR expires_at > now()) AND billing_period_start = date_trunc('month',now())
    ) WHERE billing_account_id = ${accountId}`;
      const reserve = Effect.fn("DmDispatchService.reserve")(function* (
        input: SendDmOnceInput
      ): Effect.fn.Return<Reservation, DmDispatchError> {
        const fingerprint = yield* requestFingerprint({
          connectionId: input.connectionId,
          recipientId: input.recipientId,
          recipientCommentId: input.recipientCommentId,
          message: input.message,
          buttons: input.buttons,
        });
        return yield* sql
          .withTransaction(
            Effect.gen(function* () {
              const automations = yield* sql<{
                workspaceId: string;
              }>`SELECT a.workspace_id FROM automations a JOIN active_connections c ON c.id = a.connection_id AND c.workspace_id = a.workspace_id WHERE a.id = ${input.automationId} AND a.connection_id = ${input.connectionId} AND a.enabled = true`;
              if (!automations[0]) {
                return yield* new DmDispatchError({
                  message: "Automation or connection is unavailable",
                  retryable: false,
                });
              }
              const workspaceId = automations[0].workspaceId;
              const account = yield* quota.lock(workspaceId);
              const community = yield* entitlements.isCommunity;
              if (!community) {
                yield* quota.requireActive(workspaceId);
              }
              const rows = yield* sql<{
                status: string;
                failureState: string | null;
                updatedAt: Date;
                createdAt: Date;
                requestFingerprint: string | null;
                quotaReservationId: string | null;
              }>`SELECT status, failure_state, updated_at, created_at, request_fingerprint, quota_reservation_id FROM automation_dm_dispatches WHERE provider = ${input.provider} AND event_id = ${input.eventId} AND automation_id = ${input.automationId} AND platform_user_id = ${input.recipientId} AND step_id = ${input.stepId} FOR UPDATE`;
              const prior = rows[0];
              if (
                prior?.requestFingerprint &&
                prior.requestFingerprint !== fingerprint
              ) {
                return yield* new DmDispatchError({
                  message:
                    "This delivery request was already used with different content",
                  retryable: false,
                });
              }
              if (prior?.status === "reserved") {
                if (prior.updatedAt.getTime() > Date.now() - 300_000) {
                  return yield* persistenceError(
                    "DM delivery is already in progress"
                  );
                }
                if (prior.quotaReservationId) {
                  yield* reservations.commit(prior.quotaReservationId);
                } else if (!community) {
                  yield* sql`UPDATE subscriptions SET dms_sent = dms_sent + CASE WHEN ${prior.createdAt} >= date_trunc('month',now()) THEN 1 ELSE 0 END, dms_reserved = GREATEST(0,dms_reserved - 1) WHERE billing_account_id = ${account.accountId}`;
                }
                yield* sql`UPDATE automation_dm_dispatches SET status = 'ambiguous', failure_state = 'unknown', error = 'The previous delivery has no confirmed outcome; it will not be sent again automatically' WHERE provider = ${input.provider} AND event_id = ${input.eventId} AND automation_id = ${input.automationId} AND platform_user_id = ${input.recipientId} AND step_id = ${input.stepId}`;
                if (!community) {
                  yield* refreshReserved(account.accountId);
                }
                return { _tag: "Duplicate" } as const;
              }
              if (
                prior &&
                !(
                  prior.status === "failed" && prior.failureState === "not_sent"
                )
              ) {
                return { _tag: "Duplicate" } as const;
              }
              let reservationId: string | null = null;
              if (!community) {
                const reservation = yield* reservations
                  .reserve({
                    id: crypto.randomUUID(),
                    workspaceId,
                    resource: "dmsSent",
                    amount: 1,
                    idempotencyKey: `dm:${crypto.randomUUID()}`,
                    holdUntilSettled: true,
                    scheduleExpiry: false,
                  })
                  .pipe(
                    Effect.catchTag("QuotaExceededError", () =>
                      Effect.succeed(null)
                    )
                  );
                if (!reservation) {
                  yield* sql`INSERT INTO automation_dm_dispatches(provider,event_id,automation_id,platform_user_id,step_id,status,request_fingerprint) VALUES(${input.provider},${input.eventId},${input.automationId},${input.recipientId},${input.stepId},'skipped',${fingerprint}) ON CONFLICT(provider,event_id,automation_id,platform_user_id,step_id) DO UPDATE SET status='skipped'`;
                  yield* sql`UPDATE subscriptions SET dms_skipped = dms_skipped + 1 WHERE billing_account_id = ${account.accountId}`;
                  return { _tag: "Skipped" } as const;
                }
                reservationId = reservation.id;
              }
              yield* sql`INSERT INTO automation_dm_dispatches(provider,event_id,automation_id,platform_user_id,step_id,status,request_fingerprint,quota_reservation_id) VALUES(${input.provider},${input.eventId},${input.automationId},${input.recipientId},${input.stepId},'reserved',${fingerprint},${reservationId}) ON CONFLICT(provider,event_id,automation_id,platform_user_id,step_id) DO UPDATE SET status='reserved', failure_state=NULL,error=NULL,request_fingerprint=${fingerprint},quota_reservation_id=${reservationId}`;
              if (!community) {
                yield* refreshReserved(account.accountId);
              }
              return {
                _tag: "Reserved",
                accountId: account.accountId,
                reservationId,
              } as const;
            })
          )
          .pipe(
            Effect.mapError((error) =>
              error instanceof DmDispatchError ? error : persistenceError()
            )
          );
      });
      const settle = Effect.fn("DmDispatchService.settle")(function* (
        input: SendDmOnceInput,
        reservation: Extract<Reservation, { _tag: "Reserved" }>,
        result: { messageId: string } | ProviderDmError
      ) {
        yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* sql`SELECT id FROM billing_accounts WHERE id = ${reservation.accountId} FOR UPDATE`;
              const rows = yield* sql<{
                status: string;
              }>`SELECT status FROM automation_dm_dispatches WHERE provider = ${input.provider} AND event_id = ${input.eventId} AND automation_id = ${input.automationId} AND platform_user_id = ${input.recipientId} AND step_id = ${input.stepId} FOR UPDATE`;
              if (rows[0]?.status === "sent") {
                return;
              }
              const failure = result instanceof ProviderDmError ? result : null;
              if (reservation.reservationId) {
                if (failure?.deliveryState === "not_sent") {
                  yield* reservations.release(reservation.reservationId);
                } else {
                  yield* reservations.commit(reservation.reservationId);
                }
                yield* refreshReserved(reservation.accountId);
              }
              if (failure) {
                yield* sql`UPDATE automation_dm_dispatches SET status=${failure.deliveryState === "unknown" ? "ambiguous" : "failed"},failure_state=${failure.deliveryState},error=${failure.message} WHERE provider=${input.provider} AND event_id=${input.eventId} AND automation_id=${input.automationId} AND platform_user_id=${input.recipientId} AND step_id=${input.stepId}`;
              } else if ("messageId" in result) {
                yield* sql`UPDATE automation_dm_dispatches SET status='sent',provider_message_id=${result.messageId},failure_state=NULL,error=NULL WHERE provider=${input.provider} AND event_id=${input.eventId} AND automation_id=${input.automationId} AND platform_user_id=${input.recipientId} AND step_id=${input.stepId}`;
                yield* sql`UPDATE automations SET total_triggered=total_triggered+1,total_dms_sent=total_dms_sent+1 WHERE id=${input.automationId}`;
              }
            })
          )
          .pipe(
            Effect.mapError(() =>
              persistenceError(
                "The DM outcome could not be recorded; it will not be sent again automatically"
              )
            )
          );
      });
      const sendOnce = Effect.fn("DmDispatchService.sendOnce")(function* (
        input: SendDmOnceInput
      ) {
        const reservation = yield* reserve(input);
        if (reservation._tag === "Duplicate") {
          return { _tag: "Duplicate" } as const;
        }
        if (reservation._tag === "Skipped") {
          return { _tag: "Skipped", reason: "quota" } as const;
        }
        const idempotencyKey = canonicalRequestJson([
          input.provider,
          input.eventId,
          input.automationId,
          input.recipientId,
          input.stepId,
        ]);
        const result = yield* provider
          .send({ ...input, idempotencyKey })
          .pipe(Effect.result);
        if (result._tag === "Failure") {
          yield* settle(input, reservation, result.failure);
          return yield* result.failure;
        }
        yield* settle(input, reservation, result.success);
        return { _tag: "Sent", messageId: result.success.messageId } as const;
      });
      return DmDispatchService.of({ sendOnce });
    })
  );
}
