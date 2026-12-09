import type { ApiClient } from "../client.js";
import { mutationEffect, resourceEffect } from "../resource.js";
import { defineResourceEffects, type EndpointPayload } from "./shared.js";

export const createAgencyEffects = defineResourceEffects(({ client }) => ({
  list: () =>
    resourceEffect({
      queryKey: ["agencies", "list"] as const,
      effect: () => client.agencies.list(),
    }),
  create: () =>
    mutationEffect({
      mutationKey: ["agencies", "create"] as const,
      effect: (payload: EndpointPayload<ApiClient["agencies"]["create"]>) =>
        client.agencies.create({ payload }),
    }),
  brand: (agencyId: string) =>
    resourceEffect({
      queryKey: ["agencies", agencyId, "brand"] as const,
      effect: () => client.agencies.getBrand({ params: { agencyId } }),
    }),
  patchBrand: (agencyId: string) =>
    mutationEffect({
      mutationKey: ["agencies", agencyId, "brand"] as const,
      effect: (payload: EndpointPayload<ApiClient["agencies"]["patchBrand"]>) =>
        client.agencies.patchBrand({ params: { agencyId }, payload }),
    }),
}));
