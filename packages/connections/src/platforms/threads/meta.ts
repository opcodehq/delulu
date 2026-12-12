import type { PlatformMeta } from "../../types";

export const threadsMeta: PlatformMeta = {
  name: "Threads",
  icon: "threads",
  editor: "normal",
  capabilities: {
    publish: true,
    analytics: true,
    supportsDM: false,
    multiStepConnect: false,
    supportsThreads: true,
    supportsStories: false,
    supportsDocuments: false,
  },
};
