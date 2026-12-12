import type { PlatformConnection } from "../../types";
import { snapchatAuth } from "./auth";
import { snapchatMeta, snapchatRules } from "./rules";
export const snapchatConnection: PlatformConnection = {
  id: "SNAPCHAT",
  auth: snapchatAuth,
  meta: snapchatMeta,
  rules: snapchatRules,
  settings: {
    defaults: { locale: "en_US" },
    requiresConfiguration: false,
    fields: [
      {
        key: "locale",
        type: "text",
        label: "Spotlight locale",
        description: "Language and country, for example en_US.",
      },
    ],
  },
};
