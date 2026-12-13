import { DEFAULT_BLUESKY_SETTINGS } from "@delulu/core/publishing/constants/settings";
import type { PlatformSettings } from "../../types";

export const blueskySettings: PlatformSettings = {
  defaults: DEFAULT_BLUESKY_SETTINGS,
  requiresConfiguration: false,
  fields: [
    {
      key: "languages",
      label: "Post languages",
      type: "text",
      description: "Up to three comma-separated language tags",
    },
  ],
};
