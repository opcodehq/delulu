import { DEFAULT_THREADS_SETTINGS } from "@delulu/core/publishing/constants/settings";
import {
  threadsReplyChoices,
  threadsReplyLabels,
} from "@delulu/core/publishing/threads";
import type { PlatformSettings } from "../../types";

export const threadsSettings: PlatformSettings = {
  defaults: DEFAULT_THREADS_SETTINGS,
  requiresConfiguration: false,
  fields: [
    {
      key: "replyControl",
      label: "Who can reply",
      type: "select",
      options: threadsReplyChoices.map((value) => ({
        value,
        label: threadsReplyLabels[value],
      })),
    },
    { key: "topicTag", label: "Topic", type: "text" },
    { key: "previewLink", label: "Preview link", type: "text" },
  ],
};
