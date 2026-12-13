import { DEFAULT_YOUTUBE_SETTINGS } from "@delulu/core/publishing/constants/settings";
import type { PlatformSettings } from "../../types";

export const youtubeSettings: PlatformSettings = {
  defaults: DEFAULT_YOUTUBE_SETTINGS,
  requiresConfiguration: false,
  fields: [
    {
      key: "privacy",
      label: "Privacy",
      type: "select",
      options: [
        { value: "PUBLIC", label: "Public" },
        { value: "UNLISTED", label: "Unlisted" },
        { value: "PRIVATE", label: "Private" },
      ],
    },
    {
      key: "hasPaidProductPlacement",
      label: "Paid product placement",
      type: "boolean",
    },
    { key: "madeForKids", label: "Made for kids", type: "boolean" },
    {
      key: "containsSyntheticMedia",
      label: "Realistic altered or synthetic content",
      type: "boolean",
    },
  ],
};
