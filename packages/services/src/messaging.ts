import { Context, Effect, Layer, Predicate, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { JobService } from "./jobs";

export type MessageChannel = "transactional" | "lifecycle";

export class MessageDeliveryFailure extends Schema.TaggedError<MessageDeliveryFailure>()(
  "MessageDeliveryFailure",
  {
    message: Schema.String,
    outcome: Schema.Literals(["rejected", "unknown"]),
  }
) {}

export const MessageAudience = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("billing_account"),
    billingAccountId: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("workspace"),
    billingAccountId: Schema.String,
    workspaceIds: Schema.Array(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("cancellation_receipt"),
    billingAccountId: Schema.String,
    requestId: Schema.String,
  }),
  /** The invitee may not have an account; delivery requires a pending invite. */
  Schema.Struct({
    kind: Schema.Literal("agency_invitation"),
    invitationId: Schema.String,
  }),
]);
export type MessageAudience = typeof MessageAudience.Type;

export interface LifecycleProviderApi {
  readonly name: "loops" | "noop";
  readonly supportsIdempotency?: boolean;
  readonly identify: (input: {
    readonly userId: string;
    readonly email: string;
    readonly attributes: Readonly<Record<string, unknown>>;
  }) => Effect.Effect<void, unknown>;
  readonly track: (input: {
    readonly userId: string;
    readonly email: string;
    readonly event: string;
    readonly properties: Readonly<Record<string, unknown>>;
  }) => Effect.Effect<void, unknown>;
}

export class LifecycleProvider extends Context.Service<
  LifecycleProvider,
  LifecycleProviderApi
>()("@delulu/services/LifecycleProvider") {}

export interface TransactionalEmailProviderApi {
  readonly name: "cloudflare-email" | "noop";
  readonly supportsIdempotency?: boolean;
  readonly send: (input: {
    /** Display name only; the sending address is always the verified sender. */
    readonly senderName?: string;
    readonly to: string;
    readonly subject: string;
    readonly html: string;
    readonly text: string;
    readonly replyTo?: string;
    readonly idempotencyKey: string;
  }) => Effect.Effect<{ readonly messageId?: string }, unknown>;
}

export class TransactionalEmailProvider extends Context.Service<
  TransactionalEmailProvider,
  TransactionalEmailProviderApi
>()("@delulu/services/TransactionalEmailProvider") {}

type DeliveryPayload =
  | {
      readonly kind: "identify";
      readonly userId: string;
      readonly email: string;
      readonly attributes: Readonly<Record<string, unknown>>;
    }
  | {
      readonly kind: "track";
      readonly userId: string;
      readonly email: string;
      readonly event: string;
      readonly properties: Readonly<Record<string, unknown>>;
    }
  | {
      readonly kind: "transactional";
      readonly senderName?: string;
      readonly to: string;
      readonly subject: string;
      readonly html: string;
      readonly text: string;
      readonly replyTo?: string;
    };

const randomKey = (prefix: string) => `${prefix}:${crypto.randomUUID()}`;
const cancellationAllowedEvents = new Set([
  "cancellation_scheduled",
  "subscription.active",
  "payment_failed",
  "payment_succeeded",
]);

export class MessagingService extends Context.Service<
  MessagingService,
  {
    readonly identify: (input: {
      readonly userId: string;
      readonly email: string;
      readonly attributes: Readonly<Record<string, unknown>>;
      readonly idempotencyKey?: string;
    }) => Effect.Effect<void>;
    readonly track: (input: {
      readonly userId: string;
      readonly email: string;
      readonly event: string;
      readonly properties?: Readonly<Record<string, unknown>>;
      readonly idempotencyKey?: string;
      readonly billingAccountId?: string;
    }) => Effect.Effect<void>;
    readonly preferences: (userId: string) => Effect.Effect<{
      readonly productLifecycleEnabled: boolean;
      readonly marketingEnabled: boolean;
    }>;
    readonly updatePreferences: (input: {
      readonly userId: string;
      readonly productLifecycleEnabled?: boolean;
      readonly marketingEnabled?: boolean;
    }) => Effect.Effect<void>;
    readonly sendTransactional: (input: {
      /** Null only for an `agency_invitation` audience. */
      readonly userId: string | null;
      readonly email: string;
      readonly messageType: string;
      readonly subject: string;
      readonly html: string;
      readonly text: string;
      readonly senderName?: string;
      readonly replyTo?: string;
      readonly idempotencyKey: string;
      readonly metadata?: Readonly<Record<string, unknown>>;
      readonly audience?: MessageAudience;
    }) => Effect.Effect<{ readonly status: "queued" }>;
    readonly deliver: (messageId: string) => Effect.Effect<void>;
  }
>()("@delulu/services/MessagingService") {
  static readonly layer = Layer.effect(
    MessagingService,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const jobs = yield* JobService;
      const lifecycleProvider = yield* LifecycleProvider;
      const transactionalEmailProvider = yield* TransactionalEmailProvider;

      const ensurePreferences = (userId: string) =>
        sql`INSERT INTO email_preferences (user_id) VALUES (${userId})
          ON CONFLICT (user_id) DO NOTHING`.pipe(Effect.orDie);
      const deliveryExists = (idempotencyKey: string | undefined) =>
        idempotencyKey
          ? sql<{ present: boolean }>`SELECT EXISTS(
              SELECT 1 FROM message_deliveries
              WHERE idempotency_key = ${idempotencyKey}
            ) AS present`.pipe(
              Effect.map((rows) => rows[0]?.present ?? false),
              Effect.orDie
            )
          : Effect.succeed(false);
      const enqueue = (input: {
        userId: string | null;
        idempotencyKey: string;
        channel: MessageChannel;
        messageType: string;
        provider: "loops" | "cloudflare-email" | "noop";
        payload: DeliveryPayload;
        metadata?: Readonly<Record<string, unknown>>;
        status?: "queued" | "suppressed";
        suppressionReason?: string;
      }) =>
        sql
          .withTransaction(
            Effect.gen(function* () {
              const id = `message_${crypto.randomUUID()}`;
              const rows = yield* sql<{
                id: string;
              }>`INSERT INTO message_deliveries
          (id, user_id, idempotency_key, channel, message_type, provider, status,
            payload, metadata, suppression_reason)
          VALUES (${id}, ${input.userId}, ${input.idempotencyKey},
            ${input.channel}, ${input.messageType}, ${input.provider}, ${input.status ?? "queued"},
            ${JSON.stringify(input.payload)}::jsonb, ${JSON.stringify(input.metadata ?? {})}::jsonb,
            ${input.suppressionReason ?? null})
          ON CONFLICT (idempotency_key) DO UPDATE SET idempotency_key = EXCLUDED.idempotency_key
          RETURNING id`;
              if (input.status !== "suppressed") {
                yield* jobs.enqueue({
                  workspaceId: input.userId ?? input.idempotencyKey,
                  payload: { _tag: "DeliverMessage", messageId: rows[0].id },
                  runAt: new Date(),
                  idempotencyKey: `message:${rows[0].id}`,
                  maxAttempts: 72,
                });
              }
            })
          )
          .pipe(Effect.orDie);
      const preferences = Effect.fn("MessagingService.preferences")(function* (
        userId: string
      ) {
        const load = () =>
          sql<{
            productLifecycleEnabled: boolean;
            marketingEnabled: boolean;
          }>`SELECT product_lifecycle_enabled, marketing_enabled
          FROM email_preferences WHERE user_id = ${userId}`.pipe(Effect.orDie);
        let rows = yield* load();
        if (!rows[0]) {
          yield* ensurePreferences(userId);
          rows = yield* load();
        }
        return {
          productLifecycleEnabled: rows[0]?.productLifecycleEnabled ?? true,
          marketingEnabled: rows[0]?.marketingEnabled ?? false,
        };
      });
      const identify = Effect.fn("MessagingService.identify")(
        function* (input: {
          readonly userId: string;
          readonly email: string;
          readonly attributes: Readonly<Record<string, unknown>>;
          readonly idempotencyKey?: string;
        }) {
          if (yield* deliveryExists(input.idempotencyKey)) {
            return;
          }
          yield* enqueue({
            userId: input.userId,
            idempotencyKey: input.idempotencyKey ?? randomKey("identify"),
            channel: "lifecycle",
            messageType: "identify",
            provider: lifecycleProvider.name,
            payload: { kind: "identify", ...input },
          });
        }
      );
      const track = Effect.fn("MessagingService.track")(function* (input: {
        readonly userId: string;
        readonly email: string;
        readonly event: string;
        readonly properties?: Readonly<Record<string, unknown>>;
        readonly idempotencyKey?: string;
        readonly billingAccountId?: string;
      }) {
        if (yield* deliveryExists(input.idempotencyKey)) {
          return;
        }
        const preference = yield* preferences(input.userId);
        const payload: DeliveryPayload = {
          kind: "track",
          userId: input.userId,
          email: input.email,
          event: input.event,
          properties: input.properties ?? {},
        };
        const cancellation = yield* sql<{ pending: boolean }>`SELECT EXISTS(
          SELECT 1 FROM cancellation_requests c JOIN subscriptions s ON s.billing_account_id = c.billing_account_id AND s.provider_subscription_id = c.provider_subscription_id WHERE ${input.billingAccountId ? sql`c.billing_account_id = ${input.billingAccountId}` : sql`c.billing_owner_user_id = ${input.userId}`}
            AND c.status IN ('scheduled','effective','deleting','deleted')
        ) AS pending`.pipe(Effect.orDie);
        const allowedDuringCancellation = cancellationAllowedEvents.has(
          input.event
        );
        const suppressionReason = preference.productLifecycleEnabled
          ? cancellation[0]?.pending && !allowedDuringCancellation
            ? "cancellation_pending"
            : null
          : "product_lifecycle_disabled";
        if (suppressionReason) {
          return;
        }
        yield* enqueue({
          userId: input.userId,
          idempotencyKey: input.idempotencyKey ?? randomKey(input.event),
          channel: "lifecycle",
          messageType: input.event,
          provider: lifecycleProvider.name,
          payload,
          metadata: input.billingAccountId
            ? {
                audience: {
                  kind: "billing_account",
                  billingAccountId: input.billingAccountId,
                },
              }
            : undefined,
        });
      });
      const updatePreferences = Effect.fn("MessagingService.updatePreferences")(
        function* (input: {
          readonly userId: string;
          readonly productLifecycleEnabled?: boolean;
          readonly marketingEnabled?: boolean;
        }) {
          yield* ensurePreferences(input.userId);
          yield* sql`UPDATE email_preferences SET
            product_lifecycle_enabled = COALESCE(${input.productLifecycleEnabled}, product_lifecycle_enabled),
            marketing_enabled = COALESCE(${input.marketingEnabled}, marketing_enabled),
            unsubscribed_at = CASE
              WHEN ${input.productLifecycleEnabled === false} THEN now()
              WHEN ${input.productLifecycleEnabled === true} THEN NULL
              ELSE unsubscribed_at END
            WHERE user_id = ${input.userId}`.pipe(Effect.orDie);
          const contacts = yield* sql<{
            email: string | null;
            productLifecycleEnabled: boolean;
            marketingEnabled: boolean;
          }>`SELECT u.email, p.product_lifecycle_enabled, p.marketing_enabled
            FROM users u JOIN email_preferences p ON p.user_id = u.id
            WHERE u.id = ${input.userId}`.pipe(Effect.orDie);
          const contact = contacts[0];
          if (contact?.email) {
            yield* enqueue({
              userId: input.userId,
              idempotencyKey: `preferences:${input.userId}:${contact.productLifecycleEnabled}:${contact.marketingEnabled}:${crypto.randomUUID()}`,
              channel: "lifecycle",
              messageType: "preferences_updated",
              provider: lifecycleProvider.name,
              payload: {
                kind: "identify",
                userId: input.userId,
                email: contact.email,
                attributes: {
                  product_lifecycle_enabled: contact.productLifecycleEnabled,
                  marketing_enabled: contact.marketingEnabled,
                },
              },
            });
          }
        }
      );
      const sendTransactional = Effect.fn("MessagingService.sendTransactional")(
        function* (input: {
          readonly userId: string | null;
          readonly email: string;
          readonly messageType: string;
          readonly subject: string;
          readonly html: string;
          readonly text: string;
          readonly senderName?: string;
          readonly replyTo?: string;
          readonly idempotencyKey: string;
          readonly metadata?: Readonly<Record<string, unknown>>;
          readonly audience?: MessageAudience;
        }) {
          if (
            input.userId === null &&
            input.audience?.kind !== "agency_invitation"
          ) {
            return yield* Effect.die(
              new Error(
                "A transactional recipient without a user needs an invitation audience"
              )
            );
          }
          if (yield* deliveryExists(input.idempotencyKey)) {
            return { status: "queued" as const };
          }
          yield* enqueue({
            userId: input.userId,
            idempotencyKey: input.idempotencyKey,
            channel: "transactional",
            messageType: input.messageType,
            provider: transactionalEmailProvider.name,
            payload: {
              kind: "transactional",
              senderName: input.senderName,
              to: input.email,
              subject: input.subject,
              html: input.html,
              text: input.text,
              replyTo: input.replyTo,
            },
            metadata: {
              ...input.metadata,
              ...(input.audience ? { audience: input.audience } : {}),
            },
          });
          return { status: "queued" as const };
        }
      );
      const deliver = Effect.fn("MessagingService.deliver")(function* (
        messageId: string
      ) {
        const claimed = yield* sql<{
          id: string;
          idempotencyKey: string;
          payload: unknown;
          attempts: number;
          userId: string | null;
          metadata: Record<string, unknown>;
          deliveryOutcome: string | null;
        }>`
            SELECT id, idempotency_key, payload, attempts, user_id, metadata, delivery_outcome FROM message_deliveries
            WHERE id = ${messageId} AND status IN ('queued','failed')`.pipe(
          Effect.orDie
        );
        for (const row of claimed) {
          const payload = row.payload as DeliveryPayload;
          if (row.metadata.audience !== undefined) {
            const decoded = Schema.decodeUnknownOption(MessageAudience)(
              row.metadata.audience
            );
            const audience = decoded._tag === "Some" ? decoded.value : null;
            const email =
              payload.kind === "transactional" ? payload.to : payload.email;
            const scope = audience
              ? audience.kind === "billing_account"
                ? sql`EXISTS (SELECT 1 FROM billing_accounts a WHERE a.id = ${audience.billingAccountId} AND (a.owner_user_id = ${row.userId} OR EXISTS (SELECT 1 FROM billing_account_members m WHERE m.billing_account_id = a.id AND m.user_id = ${row.userId} AND m.role IN ('owner','admin'))))`
                : audience.kind === "agency_invitation"
                  ? sql`EXISTS (SELECT 1 FROM agency_customer_invitations i WHERE i.id = ${audience.invitationId} AND i.email = ${email} AND i.revoked_at IS NULL AND i.accepted_at IS NULL AND i.expires_at > now())`
                  : audience.kind === "cancellation_receipt"
                    ? sql`EXISTS (SELECT 1 FROM cancellation_recipients r JOIN cancellation_requests c ON c.id = r.cancellation_request_id WHERE c.id = ${audience.requestId} AND c.billing_account_id = ${audience.billingAccountId} AND c.status = 'deleted' AND r.user_id = ${row.userId} AND r.email = ${email} AND r.is_payer = false)`
                    : audience.workspaceIds.length === 0
                      ? sql`false`
                      : sql`NOT EXISTS (SELECT 1 FROM unnest(${audience.workspaceIds}::text[]) requested(id) WHERE NOT EXISTS (SELECT 1 FROM live_workspace_members m JOIN workspaces w ON w.id = m.workspace_id WHERE m.user_id = ${row.userId} AND w.id = requested.id AND w.billing_account_id = ${audience.billingAccountId} AND w.deleted_at IS NULL))`
              : sql`false`;
            // An invitation is addressed to an email, not an account.
            const recipient =
              audience?.kind === "agency_invitation"
                ? sql`true`
                : sql`EXISTS (SELECT 1 FROM users u WHERE u.id = ${row.userId} AND u.email = ${email})`;
            const allowed = yield* sql<{
              allowed: boolean;
            }>`SELECT ${recipient} AND (${scope}) AS allowed`.pipe(
              Effect.orDie
            );
            if (!allowed[0]?.allowed) {
              yield* sql`UPDATE message_deliveries SET status = 'suppressed', suppression_reason = 'recipient_no_longer_authorized' WHERE id = ${row.id} AND status IN ('queued','failed')`.pipe(
                Effect.orDie
              );
              continue;
            }
          }
          if (payload.kind === "track") {
            const preference = yield* preferences(payload.userId);
            const decoded = Schema.decodeUnknownOption(MessageAudience)(
              row.metadata.audience
            );
            const audience =
              decoded._tag === "Some" && "billingAccountId" in decoded.value
                ? decoded.value
                : null;
            const cancelled = yield* sql<{ pending: boolean }>`SELECT EXISTS (
              SELECT 1 FROM cancellation_requests c JOIN subscriptions s ON s.billing_account_id = c.billing_account_id AND s.provider_subscription_id = c.provider_subscription_id
              WHERE ${audience ? sql`c.billing_account_id = ${audience.billingAccountId}` : sql`c.billing_owner_user_id = ${payload.userId}`}
              AND c.status IN ('scheduled','effective','deleting','deleted')) AS pending`.pipe(
              Effect.orDie
            );
            const reason = preference.productLifecycleEnabled
              ? cancelled[0]?.pending &&
                !cancellationAllowedEvents.has(payload.event)
                ? "cancellation_pending"
                : null
              : "product_lifecycle_disabled";
            if (reason) {
              yield* sql`UPDATE message_deliveries SET status = 'suppressed', suppression_reason = ${reason} WHERE id = ${row.id} AND status IN ('queued','failed')`.pipe(
                Effect.orDie
              );
              continue;
            }
          }
          const supportsIdempotency =
            (payload.kind === "transactional"
              ? transactionalEmailProvider.supportsIdempotency
              : lifecycleProvider.supportsIdempotency) === true;
          if (
            !supportsIdempotency &&
            ["started", "unknown"].includes(row.deliveryOutcome ?? "")
          ) {
            yield* sql`UPDATE message_deliveries SET status = 'failed', delivery_outcome = 'unknown', last_error = 'The provider outcome requires confirmation before sending this message again' WHERE id = ${row.id} AND status IN ('queued','failed')`.pipe(
              Effect.orDie
            );
            continue;
          }
          const attempted = yield* sql<{
            token: string;
          }>`UPDATE message_deliveries SET attempts = attempts + 1, delivery_attempt_id = COALESCE(delivery_attempt_id, gen_random_uuid()), delivery_started_at = COALESCE(delivery_started_at, now()), delivery_outcome = 'started'
            WHERE id = ${row.id} AND status IN ('queued','failed') AND (delivery_outcome IS NULL OR delivery_outcome = 'rejected' OR ${supportsIdempotency}) RETURNING delivery_attempt_id::text AS token`.pipe(
            Effect.orDie
          );
          if (!attempted[0]) {
            continue;
          }
          const attemptToken = attempted[0].token;
          const delivery =
            payload.kind === "identify"
              ? lifecycleProvider.identify(payload)
              : payload.kind === "track"
                ? lifecycleProvider.track(payload)
                : transactionalEmailProvider.send({
                    senderName: payload.senderName,
                    to: payload.to,
                    subject: payload.subject,
                    html: payload.html,
                    text: payload.text,
                    replyTo: payload.replyTo,
                    idempotencyKey: row.idempotencyKey,
                  });
          const result = yield* delivery.pipe(
            Effect.timeout("30 seconds"),
            Effect.result
          );
          if (result._tag === "Success") {
            const messageId =
              Predicate.isObject(result.success) &&
              Predicate.isString(result.success.messageId)
                ? result.success.messageId
                : null;
            yield* sql`UPDATE message_deliveries SET status = 'sent', sent_at = now(),
                last_error = NULL, delivery_outcome = 'succeeded', provider_message_id = ${messageId}
                , provider_response = ${JSON.stringify(messageId ? { messageId } : {})}::jsonb
                WHERE id = ${row.id} AND delivery_attempt_id = ${attemptToken}::uuid AND status IN ('queued','failed')`.pipe(
              Effect.orDie
            );
          } else {
            const rejected =
              result.failure instanceof MessageDeliveryFailure &&
              result.failure.outcome === "rejected";
            yield* sql`UPDATE message_deliveries SET
                status = 'failed',
                delivery_outcome = ${rejected ? "rejected" : "unknown"},
                last_error = ${rejected ? result.failure.message : "The provider did not confirm delivery; verify its outcome before resending"} WHERE id = ${row.id} AND delivery_attempt_id = ${attemptToken}::uuid AND status IN ('queued','failed')`.pipe(
              Effect.orDie
            );
            if (rejected || supportsIdempotency) {
              return yield* Effect.die(result.failure);
            }
          }
        }
      });
      return MessagingService.of({
        identify,
        track,
        preferences,
        updatePreferences,
        sendTransactional,
        deliver,
      });
    })
  );
}
