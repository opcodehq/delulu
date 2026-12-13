import type { PlatformConnection } from "../../types";
import { googleBusinessAuth } from "./auth";
import { googleBusinessMeta } from "./meta";
import { googleBusinessRules } from "./rules";
import { googleBusinessSettings } from "./settings";

/**
 * Isomorphic Business Profile connection. Location selection is finalised by
 * `connectGoogleBusinessLocation` in `./locations`; publishing lives in
 * `./publish` and is only reachable from the worker registry.
 */
export const googleBusinessConnection: PlatformConnection = {
  id: "GOOGLE_BUSINESS",
  meta: googleBusinessMeta,
  auth: googleBusinessAuth,
  rules: googleBusinessRules,
  settings: googleBusinessSettings,
};
