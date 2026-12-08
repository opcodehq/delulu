import { DEFAULT_PINTEREST_SETTINGS } from "@delulu/core/publishing/constants/settings";
import type { PlatformSettings } from "../../types";

export const pinterestSettings: PlatformSettings = {
  defaults: DEFAULT_PINTEREST_SETTINGS,
  requiresConfiguration: true,
  fields: [
    {
      key: "boardId",
      label: "Board",
      type: "text",
      description: "Required. Publish to this board only.",
    },
    {
      key: "boardSectionId",
      label: "Board section ID",
      type: "text",
      description: "Optional section within the selected board.",
    },
    {
      key: "destinationLink",
      label: "Destination link",
      type: "text",
      description: "Optional website opened when someone clicks the Pin.",
    },
  ],
};
