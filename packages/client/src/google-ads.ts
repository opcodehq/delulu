import { nonce } from "@delulu/contracts/advertising";
import {
  type GoogleAdsAccount,
  type GoogleAdsAssets,
  type GoogleAdsCampaigns,
  type GoogleAdsDeliverySettings,
  type GoogleAdsLinked,
  type GoogleAdsReport,
  GoogleAdsRoute,
  type GoogleAdsStatus,
  type GoogleAuditPage,
  type GoogleCampaignState,
  GoogleConsentApi,
  type GoogleConversionActions,
  type GoogleConversionStatus,
  GoogleSearchAdGroup,
  type GoogleSearchDraft,
  type GoogleSearchHistory,
  type GoogleSearchPreview,
  type GoogleSpendReview,
  googleAdsScopes,
  normalizeGoogleAdGroup,
} from "@delulu/contracts/google-advertising";
import { Effect, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import {
  type AdvertisingBrowserContext,
  consentSession,
} from "./advertising-session.js";
import { type ApiClientConfig, authenticationClient } from "./client.js";
import { runEffect } from "./effect.js";

export type GoogleConversionStatusRecord = typeof GoogleConversionStatus.Type;
export type SpendAudit = typeof GoogleAuditPage.Type;
export type SpendReview = typeof GoogleSpendReview.Type;
export type SearchHistory = typeof GoogleSearchHistory.Type;
export type SearchState = typeof GoogleCampaignState.Type;
export type SearchDraft = typeof GoogleSearchDraft.Type;
export type SearchPreview = typeof GoogleSearchPreview.Type;
export type GoogleAdAccount = typeof GoogleAdsAccount.Type;
export type GoogleAdStatus = typeof GoogleAdsStatus.Type;
export type GoogleAdLinks = typeof GoogleAdsLinked.Type;
export type GoogleAdMetrics = typeof GoogleAdsReport.Type;
export type GoogleDeliveryInventory = typeof GoogleAdsDeliverySettings.Type;
export type GoogleConversionInventory = typeof GoogleConversionActions.Type;
export type GoogleCampaignInventory = typeof GoogleAdsCampaigns.Type;
export type GoogleAdInventory = typeof GoogleAdsAssets.Type;
export function createGoogleAdsClient({ baseUrl, getToken }: ApiClientConfig) {
  return Effect.runSync(
    HttpApiClient.make(GoogleConsentApi, { baseUrl }).pipe(
      Effect.provide(authenticationClient(getToken)),
      Effect.provide(FetchHttpClient.layer)
    )
  ).googleAds;
}

function validateLink(url: string, redirectUri: string, measurement: boolean) {
  const target = new URL(url);
  const query = target.searchParams;
  const expected = {
    redirect_uri: redirectUri,
    response_type: "code",
    scope: googleAdsScopes(measurement).join(" "),
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "false",
    code_challenge_method: "S256",
  };
  const state = query.get("state");
  const keys = [
    ...Object.keys(expected),
    "state",
    "client_id",
    "code_challenge",
  ];
  if (
    target.origin !== "https://accounts.google.com" ||
    target.pathname !== "/o/oauth2/v2/auth" ||
    target.username ||
    target.password ||
    target.hash ||
    query.size !== keys.length ||
    keys.some((name) => query.getAll(name).length !== 1) ||
    Object.entries(expected).some(
      ([name, value]) => query.get(name) !== value
    ) ||
    !query.get("client_id") ||
    !Schema.is(nonce)(state) ||
    !Schema.is(nonce)(query.get("code_challenge"))
  ) {
    throw new Error("Invalid Google Ads authorization link.");
  }
  return state;
}

export function googleAdsConsent(
  client: ReturnType<typeof createGoogleAdsClient>,
  context: AdvertisingBrowserContext,
  storage: Storage
) {
  const tab = consentSession("google", context, storage, GoogleAdsRoute);
  const params = { workspaceId: context.workspaceId };
  function resolve(
    item: ReturnType<typeof tab.requireAttempt>,
    status: GoogleAdStatus
  ) {
    const { selection } = tab.current(item);
    if (
      status.phase === "completed" &&
      (!selection ||
        selection.customerId !== status.receipt.customerId ||
        selection.loginCustomerId !== status.receipt.loginCustomerId)
    ) {
      throw new Error("The saved account does not match the selection.");
    }
    if (
      ["completed", "cancelled", "expired", "uncertain"].includes(status.phase)
    ) {
      tab.clear();
    }
    return status;
  }
  async function cancel() {
    const item = tab.requireAttempt();
    return resolve(
      item,
      await runEffect(client.cancel({ params, payload: tab.proof(item) }))
    );
  }
  return {
    async start(redirectUri: string, options?: { measurement: true }) {
      if (tab.load()) {
        throw new Error("Cancel the current attempt first.");
      }
      const measurement = options?.measurement === true;
      const { attemptId, proof, url } = await runEffect(
        client.start({
          params,
          payload: measurement ? { measurement: true } : {},
        })
      );
      const state = validateLink(url, redirectUri, measurement);
      if (tab.load()) {
        throw new Error("The connection changed.");
      }
      tab.save({ attemptId, proof, state, submitted: false });
      return url;
    },
    async recover(query?: URLSearchParams) {
      const item = tab.load();
      if (!(item || query)) {
        return null;
      }
      const pending = item ?? tab.requireAttempt();
      const action = query ? tab.callback(query) : null;
      if (action?.cancel) {
        return cancel();
      }
      const status = action
        ? await runEffect(client.callback({ params, payload: action.payload }))
        : await runEffect(
            client.status({ params, payload: tab.proof(pending) })
          );
      return resolve(pending, status);
    },
    roots: () =>
      tab.discover((payload) => runEffect(client.roots({ params, payload }))),
    async inspect(rootId: string) {
      const profile = await tab.discover((proof) =>
        runEffect(client.inspect({ params, payload: { ...proof, rootId } }))
      );
      if (profile.customerId !== rootId || profile.loginCustomerId !== null) {
        throw new Error("Unexpected customer");
      }
      return profile;
    },
    async clients(rootId: string, cursor?: string) {
      const page = await tab.discover((proof) =>
        runEffect(
          client.clients({
            params,
            payload: { ...proof, rootId, ...(cursor ? { cursor } : {}) },
          })
        )
      );
      const seen = new Set([rootId]);
      for (const account of page.accounts) {
        if (
          account.loginCustomerId !== rootId ||
          seen.has(account.customerId)
        ) {
          throw new Error("Unexpected manager client");
        }
        seen.add(account.customerId);
      }
      return page;
    },
    selection: () => tab.load()?.selection,
    async complete(route: typeof GoogleAdsRoute.Type) {
      const item = tab.requireAttempt();
      const selection = {
        customerId: route.customerId,
        loginCustomerId: route.loginCustomerId,
      };
      if (
        item.selection &&
        (item.selection.customerId !== selection.customerId ||
          item.selection.loginCustomerId !== selection.loginCustomerId)
      ) {
        throw new Error("Recover the saved selection first.");
      }
      tab.save({ ...item, selection });
      return resolve(
        item,
        await runEffect(
          client.complete({
            params,
            payload: { ...tab.proof(item), ...selection },
          })
        )
      );
    },
    cancel,
  };
}

export function prepareGoogleAdGroup(value: unknown) {
  return Schema.is(GoogleSearchAdGroup)(value)
    ? normalizeGoogleAdGroup(value)
    : undefined;
}
