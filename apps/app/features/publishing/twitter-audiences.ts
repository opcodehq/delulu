import type { TwitterSettings } from "@delulu/core/publishing/post";

export const twitterReplyLabels = {
  everyone: "Everyone can reply",
  following: "Accounts you follow can reply",
  mentioned: "Only accounts you mention can reply",
  verified: "Verified accounts can reply",
  subscribers: "Only subscribers can reply",
} as const satisfies Record<TwitterSettings["replyRestriction"], string>;
