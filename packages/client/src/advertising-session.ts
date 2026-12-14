import { AdvertisingProof, nonce } from "@delulu/contracts/advertising";
import { Schema } from "effect";

export interface AdvertisingBrowserContext {
  workspaceId: string;
  userId: string;
  sessionId: string;
}

export function consentSession<S extends Schema.Decoder<unknown, never>>(
  provider: "meta" | "google",
  context: AdvertisingBrowserContext,
  storage: Storage,
  selection: S
) {
  const { workspaceId, userId, sessionId } = context;
  if (!(workspaceId && userId && sessionId)) {
    throw new Error("Sign in before connecting an ad account.");
  }
  const key =
    provider + "-ads:" + JSON.stringify([workspaceId, userId, sessionId]);
  const pending = Schema.Struct({
    ...AdvertisingProof.fields,
    state: nonce,
    submitted: Schema.Boolean,
    selection: Schema.optional(selection),
  });
  type Pending = typeof pending.Type;
  const decode = Schema.decodeUnknownSync(pending);
  function load() {
    const raw = storage.getItem(key);
    if (!raw) {
      return null;
    }
    try {
      return decode(JSON.parse(raw), { onExcessProperty: "error" });
    } catch {
      storage.removeItem(key);
      return null;
    }
  }
  function save(item: Pending) {
    const value = JSON.stringify(decode(item, { onExcessProperty: "error" }));
    storage.setItem(key, value);
    if (storage.getItem(key) !== value) {
      throw new Error("Storage unavailable.");
    }
  }
  function requireAttempt() {
    const item = load();
    if (!item) {
      throw new Error("Start a new connection in this tab.");
    }
    return item;
  }
  function proof({ attemptId, proof }: Pending) {
    return { attemptId, proof };
  }
  function current(item: Pending) {
    const stored = requireAttempt();
    if (
      stored.attemptId !== item.attemptId ||
      stored.proof !== item.proof ||
      stored.state !== item.state
    ) {
      throw new Error("The connection changed.");
    }
    return stored;
  }
  async function discover<T>(
    read: (payload: ReturnType<typeof proof>) => Promise<T>
  ) {
    const item = requireAttempt();
    const result = await read(proof(item));
    current(item);
    return result;
  }
  function callback(query: URLSearchParams) {
    const item = requireAttempt();
    if (
      query.getAll("state").length !== 1 ||
      query.get("state") !== item.state
    ) {
      throw new Error("Unrecognized callback.");
    }
    if (item.submitted) {
      return null;
    }
    if (query.has("error") && !query.has("code")) {
      return { cancel: true as const };
    }
    const code = query.get("code");
    if (!code || query.has("error") || query.getAll("code").length !== 1) {
      throw new Error("Invalid callback.");
    }
    save({ ...item, submitted: true });
    return {
      cancel: false as const,
      payload: { ...proof(item), state: item.state, code },
    };
  }
  return {
    load,
    save,
    current,
    discover,
    requireAttempt,
    proof,
    callback,
    clear: () => storage.removeItem(key),
  };
}
