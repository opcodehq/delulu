import type { PlatformMeta } from "../../types";

export const googleBusinessMeta: PlatformMeta = {
  name: "Google Business Profile",
  icon: "google-business",
  editor: "normal",
  capabilities: {
    publish: true,
    analytics: false,
    supportsDM: false,
    // One grant can manage many locations; the user picks one per connection.
    multiStepConnect: true,
    supportsThreads: false,
    supportsStories: false,
    supportsDocuments: false,
  },
};
