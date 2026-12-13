import type { RuntimeLock } from "@atproto/oauth-client";
import { Effect } from "effect";
import { fromUnknownHttp, tokenExpired } from "../../errors";
import type { ConnectionStore } from "../../services/connection-store";
import { PROVIDER } from "./constants";
import {
  type Credentials,
  decodeSession,
  encodeSession,
  makeClient,
} from "./oauth";

const reconnect = () =>
  tokenExpired(PROVIDER, "Reconnect Bluesky to authorize publishing");

export function openSession(
  store: ConnectionStore["Service"],
  id: string,
  did: string,
  raw: string
) {
  return Effect.gen(function* () {
    const initial = yield* Effect.tryPromise({
      try: () => decodeSession(raw, did),
      catch: reconnect,
    });
    const credentials: Credentials = {};
    const lock = store.withTokenRefreshLock;
    if (!lock) {
      return yield* reconnect();
    }
    // The SDK calls this around session reads and refreshes, outside media and post requests.
    const requestLock: RuntimeLock = (_, run) =>
      Effect.runPromise(
        lock(
          id,
          Effect.gen(function* () {
            const current =
              yield* store.getSocialProviderWithDecryptedTokens(id);
            if (
              current?._id !== id ||
              current.profileId !== did ||
              current.socialType !== "BLUESKY"
            ) {
              return yield* reconnect();
            }
            const fresh = yield* Effect.tryPromise({
              try: () => decodeSession(current.accessToken, did),
              catch: reconnect,
            });
            // A reconnect has a different DPoP key. Never sign with a stale session.
            if (
              initial.origin !== fresh.origin ||
              initial.value.dpopKey.kid !== fresh.value.dpopKey.kid
            ) {
              return yield* reconnect();
            }
            credentials.value = fresh.value;
            const result = yield* Effect.tryPromise({
              try: async () => await run(),
              catch: (error) => fromUnknownHttp(PROVIDER, error),
            });
            if (credentials.value && credentials.value !== fresh.value) {
              yield* store.updateSocialProvider({
                socialProviderId: id,
                accessToken: encodeSession(credentials.value, initial.origin),
              });
            }
            return result;
          })
        )
      );
    const client = makeClient(
      credentials,
      {
        get: () => undefined,
        set: () => {
          throw new Error("Login unavailable");
        },
        del: () => undefined,
      },
      initial.origin,
      requestLock
    );
    return yield* Effect.tryPromise({
      try: () => client.restore(did, "auto"),
      catch: (error) => fromUnknownHttp(PROVIDER, error),
    });
  });
}
