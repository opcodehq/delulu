import type { TokenCipher } from "@delulu/core";
import { Effect, Schema } from "effect";
import { nanoid } from "nanoid";
import type { ConnectionTemporaryStore } from "./types";

const SELECTION_TTL_SECONDS = 600;

const decodeAttempt = Schema.decodeUnknownSync(
  Schema.Struct({ state: Schema.String, targets: Schema.Unknown })
);

export interface SelectionScope {
  readonly state: string;
  readonly cipher: TokenCipher["Service"];
  readonly userId: string;
  readonly temporaryStore: ConnectionTemporaryStore;
}

/**
 * Short-lived, encrypted destination choices for OAuth flows where one grant
 * can publish to several destinations (LinkedIn Pages, Business Profile
 * locations). Entries carry credentials, so they are encrypted, bound to the
 * initiating principal and signed attempt, then deleted once a destination is connected.
 */
export const makeTargetSelection = <
  Value extends Schema.Top & { readonly DecodingServices: never },
>(options: {
  /** Temporary-store key prefix; encrypted values without an attempt must be restarted. */
  readonly prefix: string;
  readonly schema: Value;
  readonly expiredMessage: string;
}) => {
  const decode = Schema.decodeUnknownSync(options.schema);
  const key = (userId: string, selectionId: string) =>
    `${options.prefix}-${userId}-${selectionId}`;
  return {
    store: async (
      input: SelectionScope & { readonly targets: Value["Type"] }
    ): Promise<string> => {
      if (!input.state) {
        throw new Error(options.expiredMessage);
      }
      const selectionId = nanoid(24);
      const encrypted = await Effect.runPromise(
        input.cipher.encrypt(
          JSON.stringify({ state: input.state, targets: input.targets })
        )
      );
      await input.temporaryStore.put(
        key(input.userId, selectionId),
        encrypted.ciphertext,
        { expirationTtl: SELECTION_TTL_SECONDS }
      );
      return selectionId;
    },
    load: async (
      input: SelectionScope & { readonly selectionId: string }
    ): Promise<Value["Type"]> => {
      const encrypted = await input.temporaryStore.get(
        key(input.userId, input.selectionId)
      );
      if (!encrypted) {
        throw new Error(options.expiredMessage);
      }
      const decrypted = await Effect.runPromise(
        input.cipher.decrypt({ ciphertext: encrypted, cipherVersion: "v1" })
      );
      const attempt = decodeAttempt(JSON.parse(decrypted));
      if (!input.state || attempt.state !== input.state) {
        throw new Error(options.expiredMessage);
      }
      return decode(attempt.targets) as Value["Type"];
    },
    clear: (
      input: Pick<SelectionScope, "userId" | "temporaryStore"> & {
        readonly selectionId: string;
      }
    ): Promise<void> =>
      input.temporaryStore.delete(key(input.userId, input.selectionId)),
  };
};
