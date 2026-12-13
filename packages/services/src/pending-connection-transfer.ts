import { ConflictError } from "@delulu/contracts";
import type { TokenCipher } from "@delulu/core";
import { Effect, Schema } from "effect";
import type { WorkersKvNamespace } from "./automation-kv";

const PendingTransfer = Schema.Struct({
  nonce: Schema.String,
  revision: Schema.String,
  access: Schema.String,
  refresh: Schema.NullOr(Schema.String),
  expiresIn: Schema.NullOr(Schema.Number),
  username: Schema.NullOr(Schema.String),
  displayName: Schema.NullOr(Schema.String),
  metadata: Schema.String,
  subscribeInstagram: Schema.optional(Schema.Boolean),
});
const key = (nonce: string) => `connection:transfer:${nonce}`;
const restart = () =>
  new ConflictError({
    resource: "connection",
    message: "Connection transfer expired or changed. Restart authorization.",
  });

export function pendingTransfers(
  store: WorkersKvNamespace,
  cipher: TokenCipher["Service"]
) {
  return {
    stage: (grant: typeof PendingTransfer.Type) =>
      Effect.gen(function* () {
        const { ciphertext } = yield* cipher
          .encrypt(JSON.stringify(grant))
          .pipe(Effect.mapError(restart));
        yield* Effect.tryPromise({
          try: () =>
            store.put(key(grant.nonce), ciphertext, { expirationTtl: 600 }),
          catch: restart,
        });
      }),
    read: (nonce: string, revision: string) =>
      Effect.gen(function* () {
        const ciphertext = yield* Effect.tryPromise({
          try: () => store.get(key(nonce)),
          catch: restart,
        });
        if (!ciphertext) {
          return yield* restart();
        }
        const raw = yield* cipher
          .decrypt({ ciphertext, cipherVersion: "v1" })
          .pipe(Effect.mapError(restart));
        const grant = yield* Effect.try({
          try: () => Schema.decodeUnknownSync(PendingTransfer)(JSON.parse(raw)),
          catch: restart,
        });
        if (grant.nonce !== nonce || grant.revision !== revision) {
          return yield* restart();
        }
        return grant;
      }),
    discard: (nonce: string) =>
      Effect.tryPromise({
        try: () => store.delete(key(nonce)),
        catch: restart,
      }).pipe(Effect.ignore),
  };
}
