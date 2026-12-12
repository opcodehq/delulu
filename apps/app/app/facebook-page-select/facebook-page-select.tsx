"use client";

import type { FacebookPageChoice } from "@delulu/connections";
import { SocialIcon } from "@delulu/design-system/components/ui/social-icon";
import {
  BackToConnectedAccounts,
  DestinationSelect,
} from "@/features/connections/destination-select";

const copy = {
  heading: "Which Facebook Page do you want to connect?",
  description:
    "Choose a Page where you can publish. Reports also require access to Page insights.",
  loading: "Loading Facebook Pages…",
  groupLabel: "Facebook Page",
  invalid: "This Facebook connection attempt is invalid. Start again.",
  empty: "No Facebook Pages are available.",
  loadFailed: "Could not load your Facebook Pages.",
  connectFailed: "Could not connect this Facebook Page.",
};

export function FacebookPageSelect() {
  return (
    <DestinationSelect<FacebookPageChoice>
      apiPath="facebook-page"
      copy={copy}
      mark={<SocialIcon className="size-6 shrink-0" type="FACEBOOK" />}
      notice={(pages) =>
        pages.some((page) => page.canPublish) ? null : (
          <output className="block text-muted-foreground text-sm">
            You need permission to create content on a Page before you can
            connect it.
            <BackToConnectedAccounts />
          </output>
        )
      }
      provider="facebook"
      toChoice={(page) => ({
        id: page.id,
        name: page.name,
        disabled: !page.canPublish,
        detail: page.canPublish
          ? page.canAnalyze
            ? "Can publish and analyze"
            : "Publishing only"
          : "Publishing unavailable",
      })}
    />
  );
}
