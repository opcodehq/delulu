import { ConflictError, ForbiddenError } from "@delulu/contracts";
import { Context, Effect, Layer, Schema } from "effect";
import { ClerkAdminConfig } from "./clerk-admin";

const ClerkEmail = Schema.Struct({
  email_address: Schema.String,
  verification: Schema.NullOr(Schema.Struct({ status: Schema.String })),
});
const ClerkRecipient = Schema.Struct({
  id: Schema.String,
  email_addresses: Schema.Array(ClerkEmail),
});

/** A user table email is contact data, not proof that the recipient owns it. */
export class VerifiedRecipientService extends Context.Service<
  VerifiedRecipientService,
  {
    readonly requireEmail: (
      externalUserId: string,
      email: string
    ) => Effect.Effect<void, ForbiddenError | ConflictError>;
  }
>()("@delulu/services/VerifiedRecipientService") {
  static readonly layer = Layer.effect(
    VerifiedRecipientService,
    Effect.gen(function* () {
      const config = yield* ClerkAdminConfig;
      return VerifiedRecipientService.of({
        requireEmail: Effect.fn("VerifiedRecipientService.requireEmail")(
          function* (externalUserId: string, email: string) {
            if (!config.secretKey) {
              return yield* new ConflictError({
                resource: "invitation",
                message: "Recipient verification is not configured",
              });
            }
            const response = yield* Effect.tryPromise({
              try: () =>
                fetch(
                  `https://api.clerk.com/v1/users/${encodeURIComponent(externalUserId)}`,
                  {
                    headers: { authorization: `Bearer ${config.secretKey}` },
                    signal: AbortSignal.timeout(10_000),
                  }
                ),
              catch: () =>
                new ConflictError({
                  resource: "invitation",
                  message: "Unable to verify invitation recipient. Try again.",
                }),
            });
            if (!response.ok) {
              return yield* new ConflictError({
                resource: "invitation",
                message: "Unable to verify invitation recipient. Try again.",
              });
            }
            const body = yield* Effect.tryPromise({
              try: () => response.json(),
              catch: () =>
                new ConflictError({
                  resource: "invitation",
                  message:
                    "Recipient verification returned an invalid response",
                }),
            });
            const recipient = yield* Schema.decodeUnknownEffect(ClerkRecipient)(
              body
            ).pipe(
              Effect.mapError(
                () =>
                  new ConflictError({
                    resource: "invitation",
                    message:
                      "Recipient verification returned an invalid response",
                  })
              )
            );
            if (
              recipient.id !== externalUserId ||
              !recipient.email_addresses.some(
                (item) =>
                  item.verification?.status === "verified" &&
                  item.email_address.toLowerCase() === email
              )
            ) {
              return yield* new ForbiddenError({
                message:
                  "Sign in with the verified email address this invitation was sent to",
              });
            }
          }
        ),
      });
    })
  );
}
