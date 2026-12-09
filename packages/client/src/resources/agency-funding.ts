import type { ApiClient } from "../client.js";
import { mutationEffect, resourceEffect } from "../resource.js";
import { defineResourceEffects, type EndpointPayload } from "./shared.js";

export const createAgencyFundingEffects = defineResourceEffects(
  ({ client }) => ({
    list: () =>
      resourceEffect({
        queryKey: ["agencies", "billing-accounts"],
        effect: () => client.agencyFunding.list(),
      }),
    get: (agencyId: string) =>
      resourceEffect({
        queryKey: ["agencies", agencyId, "funding"],
        effect: () => client.agencyFunding.get({ params: { agencyId } }),
      }),
    checkout: (agencyId: string) =>
      mutationEffect({
        mutationKey: ["agencies", agencyId, "funding", "checkout"],
        effect: (
          payload: EndpointPayload<ApiClient["agencyFunding"]["checkout"]>
        ) => client.agencyFunding.checkout({ params: { agencyId }, payload }),
      }),
    resumeCheckout: (agencyId: string) =>
      mutationEffect({
        mutationKey: ["agencies", agencyId, "funding", "resumeCheckout"],
        effect: () =>
          client.agencyFunding.resumeCheckout({ params: { agencyId } }),
      }),
    portal: (agencyId: string) =>
      mutationEffect({
        mutationKey: ["agencies", agencyId, "funding", "portal"],
        effect: () => client.agencyFunding.portal({ params: { agencyId } }),
      }),
  })
);
