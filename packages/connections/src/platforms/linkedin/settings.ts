import { DEFAULT_LINKEDIN_SETTINGS } from "@delulu/core/publishing/constants/settings";
import {
  linkedInAudienceLabels,
  linkedInAudiences,
} from "@delulu/core/publishing/linkedin";
import type { PlatformSettings } from "../../types";

export const linkedinSettings: PlatformSettings = {
  defaults: DEFAULT_LINKEDIN_SETTINGS,
  requiresConfiguration: false,
  fields: [
    { key: "disableResharing", label: "Disable resharing", type: "boolean" },
    {
      key: "visibility",
      label: "Visibility",
      type: "select",
      options: linkedInAudiences.map((value) => ({
        value,
        label: linkedInAudienceLabels[value],
      })),
    },
  ],
};
