import {
  LifecycleProvider,
  MessageDeliveryFailure,
  TransactionalEmailProvider,
} from "@delulu/services";
import { Effect, Layer } from "effect";
import type { Env } from "./env";

const loopsRequest = (token: string, path: string, body: unknown) =>
  Effect.tryPromise({
    try: async (signal) => {
      const response = await fetch(`https://app.loops.so/api/v1${path}`, {
        method: "POST",
        signal,
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        throw new MessageDeliveryFailure({
          message:
            "The lifecycle provider rejected or could not confirm the event",
          outcome:
            response.status >= 400 &&
            response.status < 500 &&
            response.status !== 408 &&
            response.status !== 409
              ? "rejected"
              : "unknown",
        });
      }
    },
    catch: (cause) =>
      cause instanceof MessageDeliveryFailure
        ? cause
        : new MessageDeliveryFailure({
            message: "The lifecycle provider did not confirm the event",
            outcome: "unknown",
          }),
  });

const lifecycleProviderLayer = (env: Env) =>
  Layer.succeed(
    LifecycleProvider,
    LifecycleProvider.of({
      name: "loops",
      supportsIdempotency: false,
      identify: (input) =>
        env.LOOPS_API_KEY
          ? loopsRequest(env.LOOPS_API_KEY, "/contacts/create", {
              email: input.email,
              userId: input.userId,
              ...input.attributes,
            })
          : Effect.fail(
              new MessageDeliveryFailure({
                message: "Lifecycle provider is not configured",
                outcome: "rejected",
              })
            ),
      track: (input) =>
        env.LOOPS_API_KEY
          ? loopsRequest(env.LOOPS_API_KEY, "/events/send", {
              email: input.email,
              eventName: input.event,
              eventProperties: input.properties,
            })
          : Effect.fail(
              new MessageDeliveryFailure({
                message: "Lifecycle provider is not configured",
                outcome: "rejected",
              })
            ),
    })
  );

const transactionalEmailProviderLayer = (env: Env) =>
  Layer.succeed(
    TransactionalEmailProvider,
    TransactionalEmailProvider.of({
      name: "cloudflare-email",
      supportsIdempotency: false,
      send: (input) =>
        env.EMAIL && env.CLOUDFLARE_EMAIL_FROM
          ? input.from && input.from.email !== env.CLOUDFLARE_EMAIL_FROM
            ? Effect.fail(
                new MessageDeliveryFailure({
                  message:
                    "Approved sender does not match the configured transactional sender",
                  outcome: "rejected",
                })
              )
            : Effect.tryPromise({
                try: () =>
                  env.EMAIL!.send({
                    from: {
                      email: input.from?.email ?? env.CLOUDFLARE_EMAIL_FROM!,
                      name: input.from?.name ?? "Delulu Social",
                    },
                    to: input.to,
                    subject: input.subject,
                    html: input.html,
                    text: input.text,
                    headers: {
                      // Correlation only; the transport does not promise deduplication.
                      "x-idempotency-key": input.idempotencyKey,
                      ...(input.replyTo ? { "reply-to": input.replyTo } : {}),
                    },
                  }),
                catch: () =>
                  new MessageDeliveryFailure({
                    message: "The email provider did not confirm delivery",
                    outcome: "unknown",
                  }),
              }).pipe(
                Effect.flatMap((result) =>
                  result.messageId
                    ? Effect.succeed(result)
                    : Effect.fail(
                        new MessageDeliveryFailure({
                          message:
                            "The email provider accepted the call without a delivery receipt",
                          outcome: "unknown",
                        })
                      )
                )
              )
          : Effect.fail(
              new MessageDeliveryFailure({
                message: "Transactional email is not configured",
                outcome: "rejected",
              })
            ),
    })
  );

export const messagingProvidersLayer = (env: Env) =>
  Layer.mergeAll(
    lifecycleProviderLayer(env),
    transactionalEmailProviderLayer(env)
  );
