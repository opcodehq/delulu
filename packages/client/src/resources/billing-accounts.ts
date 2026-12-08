import { resourceEffect } from "../resource.js";
import { defineResourceEffects } from "./shared.js";

export const createBillingAccountEffects = defineResourceEffects(
  ({ client }) => ({
    personal: () =>
      resourceEffect({
        queryKey: ["billing-accounts", "personal"] as const,
        effect: () => client.billingAccounts.personal(),
      }),
    agency: (agencyId: string) =>
      resourceEffect({
        queryKey: ["billing-accounts", "agency", agencyId] as const,
        effect: () => client.billingAccounts.agency({ params: { agencyId } }),
      }),
  })
);
