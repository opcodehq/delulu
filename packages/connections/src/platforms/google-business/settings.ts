import { DEFAULT_GOOGLE_BUSINESS_SETTINGS } from "@delulu/core/publishing/google-business";
import type { PlatformSettings } from "../../types";

export const googleBusinessSettings: PlatformSettings = {
  defaults: DEFAULT_GOOGLE_BUSINESS_SETTINGS,
  // A plain update publishes with defaults; events and offers are validated
  // against the per-target settings at write and publish time.
  requiresConfiguration: false,
};
