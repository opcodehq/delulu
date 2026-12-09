import { resourceEffect } from "../resource.js";
import { defineResourceEffects } from "./shared.js";

export const createBrandEffects = defineResourceEffects(({ client }) => ({
  workspace: (workspaceId: string) =>
    resourceEffect({
      queryKey: ["workspace", workspaceId, "brand"] as const,
      effect: () => client.workspaceBrands.get({ params: { workspaceId } }),
    }),
}));
