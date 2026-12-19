import { JoseKey } from "@atproto/jwk-jose";
import {
  type InternalStateData,
  OAuthClient,
  type RuntimeLock,
  type Session,
  type StateStore,
} from "@atproto/oauth-client";
import { Effect } from "effect";
import type { ConnectContext } from "../../types";
import { BLUESKY_HOST, blueskyMetadata } from "./constants";

function encode(value: Session | InternalStateData) {
  const dpopKey = value.dpopKey.privateJwk;
  if (!dpopKey) {
    throw new Error("Missing signing key");
  }
  return { ...value, dpopKey };
}

export function encodeSession(session: Session, origin: string) {
  return JSON.stringify({ origin, session: encode(session) });
}

export async function decodeSession(raw: string, did: string) {
  const { origin, session } = JSON.parse(raw);
  if (
    typeof origin !== "string" ||
    session.tokenSet.sub !== did ||
    session.tokenSet.iss !== BLUESKY_HOST
  ) {
    throw new Error("Invalid session");
  }
  const value: Session = {
    ...session,
    dpopKey: await JoseKey.fromJWK(session.dpopKey),
  };
  return { origin, value };
}

export function pending({
  temporaryStore,
  tokenCipher,
}: ConnectContext): StateStore {
  if (!(temporaryStore && tokenCipher)) {
    throw new Error("Missing OAuth storage");
  }
  const key = (nonce: string) => "bluesky:oauth:" + nonce;
  return {
    async set(nonce, data) {
      const encrypted = await Effect.runPromise(
        tokenCipher.encrypt(JSON.stringify({ nonce, ...encode(data) }))
      );
      await temporaryStore.put(key(nonce), encrypted.ciphertext, {
        expirationTtl: 600,
      });
    },
    async get(nonce) {
      if (!nonce || nonce.length > 128) {
        return;
      }
      const ciphertext = await temporaryStore.get(key(nonce));
      if (!ciphertext) {
        return;
      }
      const data = JSON.parse(
        await Effect.runPromise(
          tokenCipher.decrypt({ ciphertext, cipherVersion: "v1" })
        )
      );
      if (data.nonce !== nonce || data.iss !== BLUESKY_HOST) {
        return;
      }
      return { ...data, dpopKey: await JoseKey.fromJWK(data.dpopKey) };
    },
    del: (nonce) => temporaryStore.delete(key(nonce)),
  };
}

export async function blueskySignedState(ctx: ConnectContext, nonce: string) {
  return (await pending(ctx).get(nonce))?.appState ?? "";
}

// Restrict discovery and authenticated traffic to Bluesky-hosted accounts.
const hostedFetch: typeof fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (
    url.protocol !== "https:" ||
    url.port ||
    url.username ||
    url.password ||
    !(
      ["bsky.social", "public.api.bsky.app", "plc.directory"].includes(
        url.hostname
      ) || url.hostname.endsWith(".bsky.network")
    )
  ) {
    throw new Error("Unsupported Bluesky host");
  }
  const signal =
    init?.signal ?? (input instanceof Request ? input.signal : undefined);
  const timeout = AbortSignal.timeout(
    url.pathname.endsWith(".uploadBlob") ? 300_000 : 15_000
  );
  return fetch(input, {
    ...init,
    redirect: "manual",
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
};

export interface Credentials {
  value?: Session;
}

export function makeClient(
  credentials: Credentials,
  stateStore: StateStore,
  origin?: string,
  requestLock?: RuntimeLock
) {
  return new OAuthClient({
    responseMode: "query",
    clientMetadata: blueskyMetadata(origin),
    stateStore,
    sessionStore: {
      get: (sub) =>
        credentials.value?.tokenSet.sub === sub ? credentials.value : undefined,
      set: (sub, value) => {
        if (sub !== value.tokenSet.sub) {
          throw new Error("Account changed");
        }
        credentials.value = value;
      },
      del: () => {
        credentials.value = undefined;
      },
    },
    handleResolver: "https://public.api.bsky.app",
    fetch: hostedFetch,
    runtimeImplementation: {
      createKey: (algs) =>
        JoseKey.generate(
          algs.filter((alg) => alg === "ES256"),
          crypto.randomUUID()
        ),
      getRandomValues: (length) =>
        crypto.getRandomValues(new Uint8Array(length)),
      digest: async (data, alg) =>
        new Uint8Array(
          await crypto.subtle.digest(alg.name.replace("sha", "SHA-"), data)
        ),
      requestLock,
    },
  });
}
