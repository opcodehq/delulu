"use client";

import { SocialIcon } from "@delulu/design-system/components/ui/social-icon";
import {
  BackToConnectedAccounts,
  DestinationSelect,
} from "@/features/connections/destination-select";

interface LinkedInTarget {
  readonly id: string;
  readonly name: string;
  readonly username?: string;
  readonly type: "member" | "organization";
}

const copy = {
  heading: "Where do you want to post?",
  description:
    "Choose your LinkedIn profile or a Page you manage. You can connect another destination later.",
  loading: "Loading LinkedIn destinations…",
  groupLabel: "LinkedIn destination",
  invalid: "This LinkedIn connection attempt is invalid. Start again.",
  empty: "No LinkedIn accounts are available.",
  loadFailed: "Could not load your LinkedIn accounts.",
  connectFailed: "Could not connect this LinkedIn account.",
};

export function LinkedInAccountSelect() {
  return (
    <DestinationSelect<LinkedInTarget>
      apiPath="linkedin"
      copy={copy}
      mark={
        <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-sky-700">
          <SocialIcon className="size-4 text-white" type="LINKEDIN" />
        </span>
      }
      notice={(targets, searchParams) =>
        targets.some((target) => target.type === "organization") ? null : (
          <output className="block space-y-1 text-muted-foreground text-sm">
            <p>
              {searchParams.get("pages") === "unavailable"
                ? "We couldn't load your LinkedIn Pages. You can continue with your profile, or go back and reconnect to try again."
                : "LinkedIn returned no eligible Pages for this account. Check that you have permission to publish on the Page, or reconnect with the account that manages it."}
            </p>
            <BackToConnectedAccounts />
          </output>
        )
      }
      provider="linkedin"
      toChoice={(target) => ({
        id: target.id,
        name: target.name,
        detail: `${target.type === "organization" ? "LinkedIn Page" : "Personal profile"}${target.username ? ` · ${target.username}` : ""}`,
      })}
    />
  );
}
