"use client";

import { SocialIcon } from "@delulu/design-system/components/ui/social-icon";
import {
  BackToConnectedAccounts,
  DestinationSelect,
} from "@/features/connections/destination-select";

interface GoogleBusinessLocation {
  readonly id: string;
  readonly title: string;
  readonly address?: string;
  readonly eligible: boolean;
}

const copy = {
  heading: "Which location do you want to post to?",
  description:
    "Choose a Business Profile location you manage. Each location is connected separately, so you can add more later.",
  loading: "Loading business locations…",
  groupLabel: "Business Profile location",
  invalid:
    "This Google Business Profile connection attempt is invalid. Start again.",
  empty: "No Business Profile locations are available.",
  loadFailed: "Could not load your Business Profile locations.",
  connectFailed: "Could not connect this location.",
};

export function GoogleBusinessLocationSelect() {
  return (
    <DestinationSelect<GoogleBusinessLocation>
      apiPath="google-business"
      copy={copy}
      mark={
        <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-[#4285F4]">
          <SocialIcon className="size-4 text-white" type="GOOGLE_BUSINESS" />
        </span>
      }
      notice={(locations) =>
        locations.some((location) => location.eligible) ? null : (
          <output className="block space-y-1 text-muted-foreground text-sm">
            <p>
              None of these locations can publish yet. Google only accepts posts
              from verified locations in good standing. Finish verification in
              Business Profile, then reconnect.
            </p>
            <BackToConnectedAccounts />
          </output>
        )
      }
      provider="google_business"
      toChoice={(location) => ({
        id: location.id,
        name: location.title,
        detail: location.eligible
          ? (location.address ?? "Verified location")
          : `Not verified${location.address ? ` · ${location.address}` : ""}`,
        disabled: !location.eligible,
      })}
    />
  );
}
