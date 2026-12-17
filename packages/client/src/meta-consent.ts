import {
  type MetaAdPage,
  type MetaAdSetPage,
  type MetaBudgetAudit,
  type MetaBudgetReview,
  MetaCampaignDraft,
  type MetaCampaignHistory,
  type MetaCampaignPage,
  type MetaCampaignPreview,
  type MetaCampaignState,
  MetaConsentApi,
  type MetaConversionStatus,
  type MetaCreativePage,
  type MetaLinkedPage,
  type MetaMode,
  type MetaPage,
  type MetaPixelLink,
  MetaReceipt,
  type MetaReportPage,
  type MetaStatus,
  metaAdsScope,
} from "@delulu/contracts/meta-advertising";
import { Effect, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import {
  type AdvertisingBrowserContext,
  consentSession,
} from "./advertising-session.js";
import { type ApiClientConfig, authenticationClient } from "./client.js";
import { runEffect } from "./effect.js";

const dialog = /^\/v[0-9]+\.[0-9]+\/dialog\/oauth$/;
export const decodeMetaCampaignDraft =
  Schema.decodeUnknownSync(MetaCampaignDraft);
export type MetaPixelLinkRecord = typeof MetaPixelLink.Type;
export type MetaConversionStatusRecord = typeof MetaConversionStatus.Type;
export type MetaBudgetHistory = typeof MetaBudgetAudit.Type;
export type BudgetReview = typeof MetaBudgetReview.Type;
export type MetaHistory = typeof MetaCampaignHistory.Type;
export type MetaPreview = typeof MetaCampaignPreview.Type;
export type MetaDelivery = typeof MetaCampaignState.Type;
export type MetaSelection = typeof MetaReceipt.Type;
export type MetaAccountsPage = typeof MetaPage.Type;
export type LinkedMetaPage = typeof MetaLinkedPage.Type;
export type MetaAdInventory = typeof MetaAdPage.Type;
export type MetaCampaignInventory = typeof MetaCampaignPage.Type;
export type MetaAdSetInventory = typeof MetaAdSetPage.Type;
export type MetaCreativeLibrary = typeof MetaCreativePage.Type;
export type MetaAdReport = typeof MetaReportPage.Type;
export type MetaAuthorization = typeof MetaStatus.Type;
export type MetaBrowserContext = AdvertisingBrowserContext;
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
  const params = { workspaceId: context.workspaceId };
  const {
    load,
    save,
    requireAttempt,
    proof,
    callback,
    current: check,
    discover,
    clear,
  } = consentSession("meta", context, storage, MetaReceipt);
  function resolve(
    item: ReturnType<typeof requireAttempt>,
    status: MetaAuthorization
  ) {
    const current = check(item);
    if (
      status.phase === "completed" &&
      (!current.selection ||
        status.receipt.completionId !== current.selection.completionId ||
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
      clear();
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
    async start(redirectUri: string, mode: MetaMode = "report") {
      if (load()) {
        throw new Error("Cancel the current attempt first.");
      }
      const { attemptId, proof, url } = await runEffect(
        client.start({ params, payload: mode === "manage" ? { mode } : {} })
      );
      const target = new URL(url);
      const state = target.searchParams.get("state");
      if (
        target.origin !== "https://www.facebook.com" ||
        target.hash ||
        target.searchParams.size !== 5 ||
        !target.searchParams.get("client_id") ||
        target.username ||
        target.password ||
        !dialog.test(target.pathname) ||
        ["state", "redirect_uri", "scope", "client_id", "response_type"].some(
          (name) => target.searchParams.getAll(name).length !== 1
        ) ||
        target.searchParams.get("response_type") !== "code" ||
        target.searchParams.get("redirect_uri") !== redirectUri ||
        target.searchParams.get("scope") !== metaAdsScope(mode) ||
        !state ||
        load()
      ) {
        throw new Error("Invalid authorization link.");
      }
      save({ attemptId, proof, state, submitted: false });
      return target.href;
    },
    async recover(query?: URLSearchParams) {
      const item = load();
      if (query && item) {
        const action = callback(query);
        if (action?.cancel) {
          return cancel();
        }
        if (action) {
          return resolve(
            item,
            await runEffect(
              client.callback({ params, payload: action.payload })
            )
          );
        }
      }
      if (query && !item) {
        throw new Error("Unrecognized callback.");
      }
      if (!item) {
        return null;
      }
      const request = { params, payload: proof(item) };
      const status = await runEffect(client.status(request));
      check(item);
      return resolve(
        item,
        status.phase === "received"
          ? await runEffect(client.resume(request))
          : status
      );
    },
    accounts(cursor?: string) {
      return discover((payload) =>
        runEffect(
          client.accounts({
            params,
            payload: { ...payload, ...(cursor ? { cursor } : {}) },
          })
        )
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
