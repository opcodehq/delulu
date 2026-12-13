import {
  MetaConsentApi,
  type MetaCreativePage,
  type MetaLinkedPage,
  type MetaPage,
  MetaProof,
  MetaReceipt,
  type MetaReportPage,
  type MetaStatus,
} from "@delulu/contracts/meta-advertising";
import { Effect, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import { type ApiClientConfig, authenticationClient } from "./client.js";
import { runEffect } from "./effect.js";

const dialog = /^\/v[0-9]+\.[0-9]+\/dialog\/oauth$/;
const pending = Schema.Struct({
  ...MetaProof.fields,
  state: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/)),
  submitted: Schema.Boolean,
  selection: Schema.optional(MetaReceipt),
});
type Pending = typeof pending.Type;
export type MetaSelection = typeof MetaReceipt.Type;
export type MetaAccountsPage = typeof MetaPage.Type;
export type LinkedMetaPage = typeof MetaLinkedPage.Type;
export type MetaCreativeLibrary = typeof MetaCreativePage.Type;
export type MetaAdReport = typeof MetaReportPage.Type;
export type MetaAuthorization = typeof MetaStatus.Type;
export interface MetaBrowserContext {
  workspaceId: string;
  sessionId: string;
  userId: string;
}

export function createMetaConsentClient({
  baseUrl,
  getToken,
}: ApiClientConfig) {
  return Effect.runSync(
    HttpApiClient.make(MetaConsentApi, { baseUrl }).pipe(
      Effect.provide(authenticationClient(getToken)),
      Effect.provide(FetchHttpClient.layer)
    )
  ).metaAds;
}

// Keep the proof in this tab. Never persist the authorization code or any provider token.
export function metaConsent(
  client: ReturnType<typeof createMetaConsentClient>,
  context: MetaBrowserContext,
  storage: Storage
) {
  const { workspaceId, userId, sessionId } = context;
  if (!(workspaceId && userId && sessionId)) {
    throw new Error("Sign in before connecting Meta.");
  }
  const params = { workspaceId };
  const key = "meta-ads:" + JSON.stringify([workspaceId, userId, sessionId]);
  const load = () => {
    const raw = storage.getItem(key);
    if (!raw) {
      return null;
    }
    try {
      return Schema.decodeUnknownSync(pending)(JSON.parse(raw), {
        onExcessProperty: "error",
      });
    } catch {
      storage.removeItem(key);
      return null;
    }
  };
  const requireAttempt = () => {
    const item = load();
    if (!item) {
      throw new Error("Start a new Meta connection in this tab.");
    }
    return item;
  };
  const save = (item: Pending) => {
    const value = JSON.stringify(item);
    storage.setItem(key, value);
    if (storage.getItem(key) !== value) {
      throw new Error("Storage unavailable.");
    }
  };
  const proof = ({ attemptId, proof }: Pending) => ({ attemptId, proof });
  function resolve(item: Pending, status: MetaAuthorization) {
    const current = load();
    if (current?.attemptId !== item.attemptId) {
      throw new Error("The connection changed.");
    }
    if (
      status.phase === "completed" &&
      current.selection &&
      (status.receipt.completionId !== current.selection.completionId ||
        JSON.stringify(status.receipt.accountIds) !==
          JSON.stringify(current.selection.accountIds))
    ) {
      throw new Error("The receipt does not match the submitted selection.");
    }
    if (
      status.phase === "completed" ||
      status.phase === "expired" ||
      status.phase === "cancelled" ||
      status.phase === "uncertain"
    ) {
      storage.removeItem(key);
    }
    return status;
  }
  async function cancel() {
    const item = requireAttempt();
    return resolve(
      item,
      await runEffect(client.cancel({ params, payload: proof(item) }))
    );
  }
  return {
    async start(redirectUri: string) {
      if (load()) {
        throw new Error("Cancel the current attempt first.");
      }
      const { attemptId, proof, url } = await runEffect(
        client.start({ params, payload: {} })
      );
      const target = new URL(url);
      const state = target.searchParams.get("state");
      if (
        target.origin !== "https://www.facebook.com" ||
        target.username ||
        target.password ||
        !dialog.test(target.pathname) ||
        ["state", "redirect_uri", "scope", "client_id", "response_type"].some(
          (name) => target.searchParams.getAll(name).length !== 1
        ) ||
        target.searchParams.get("response_type") !== "code" ||
        target.searchParams.get("redirect_uri") !== redirectUri ||
        target.searchParams.get("scope") !== "ads_read" ||
        !state ||
        load()
      ) {
        throw new Error("Invalid authorization link.");
      }
      save(
        Schema.decodeUnknownSync(pending)({
          attemptId,
          proof,
          state,
          submitted: false,
        })
      );
      return target.href;
    },
    async recover(query?: URLSearchParams) {
      const item = load();
      if (query) {
        if (
          !item ||
          query.getAll("state").length !== 1 ||
          query.get("state") !== item.state
        ) {
          throw new Error("Unrecognized callback.");
        }
        if (!item.submitted) {
          if (query.has("error") && !query.has("code")) {
            return cancel();
          }
          const code = query.get("code");
          if (
            !code ||
            query.has("error") ||
            query.getAll("code").length !== 1
          ) {
            throw new Error("Invalid callback.");
          }
          save({ ...item, submitted: true });
          return resolve(
            item,
            await runEffect(
              client.callback({
                params,
                payload: { ...proof(item), state: item.state, code },
              })
            )
          );
        }
      }
      if (!item) {
        return null;
      }
      const request = { params, payload: proof(item) };
      const status = await runEffect(client.status(request));
      return resolve(
        item,
        status.phase === "received"
          ? await runEffect(client.resume(request))
          : status
      );
    },
    accounts(cursor?: string) {
      const item = requireAttempt();
      return runEffect(
        client.accounts({
          params,
          payload: { ...proof(item), ...(cursor ? { cursor } : {}) },
        })
      );
    },
    selection: () => load()?.selection,
    async complete(ids: readonly string[]) {
      const item = requireAttempt();
      const accountIds = [...new Set(ids)].sort();
      const selection = item.selection ?? {
        accountIds,
        completionId: crypto.randomUUID(),
      };
      if (JSON.stringify(selection.accountIds) !== JSON.stringify(accountIds)) {
        throw new Error(
          "Recover the previous selection before changing accounts."
        );
      }
      Schema.decodeUnknownSync(MetaReceipt)(selection);
      save({ ...item, selection });
      const receipt = await runEffect(
        client.complete({ params, payload: { ...proof(item), ...selection } })
      );
      return resolve(item, { phase: "completed", receipt });
    },
    cancel,
  };
}
