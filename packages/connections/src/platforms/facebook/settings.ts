import { DEFAULT_FACEBOOK_SETTINGS } from "@delulu/core/publishing/constants/settings";
import type { PlatformSettings } from "../../types";

export const facebookSettings: PlatformSettings = {
  defaults: DEFAULT_FACEBOOK_SETTINGS,
  requiresConfiguration: false,
  fields: [
    { key: "shareToStory", label: "Publish as Story only", type: "boolean" },
    {
      key: "destinationLink",
      label: "Page link",
      type: "text",
      description: "Optional link for a message without media.",
    },
    {
      key: "privacy",
      label: "Audience",
      type: "select",
      options: [{ value: "PUBLIC", label: "Public" }],
    },
  ],
};
