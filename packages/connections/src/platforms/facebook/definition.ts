import type { PlatformConnection } from "../../types";
import { facebookAuth } from "./auth";
import { facebookMeta } from "./meta";
import { facebookRules } from "./rules";
import { facebookSettings } from "./settings";

export const facebookConnection: PlatformConnection = {
  id: "FACEBOOK",
  meta: facebookMeta,
  auth: facebookAuth,
  rules: facebookRules,
  settings: facebookSettings,
};
