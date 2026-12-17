"use client";

import { DEFAULT_LINKEDIN_SETTINGS } from "@delulu/core/publishing/constants/settings";
import {
  isLinkedInAudience,
  isLinkedInPage,
  linkedInAudienceIssue,
  linkedInAudienceLabels,
  linkedInAudiences,
} from "@delulu/core/publishing/linkedin";
import { Label } from "@delulu/design-system/components/ui/label";
import { Switch } from "@delulu/design-system/components/ui/switch";
import { useStore } from "@/features/publishing/store";
import { useApiClient } from "@/shell/providers/api-client";
import { useWorkspace } from "@/shell/providers/workspace";
import { useResourceAtom } from "@/shell/state/resources";
import { LinkCardEditor } from "../../link-card";
import { LinkedInMentionEditor } from "../../linkedin-mentions";
import { LinkedInReshareEditor } from "../../linkedin-reshare";
import { PollEditor } from "../poll-editor";

export function LinkedInSettingsDisplay({
  providerId,
}: {
  providerId: string;
}) {
  const { workspaceId } = useWorkspace();
  const { resources } = useApiClient();
  const connections = useResourceAtom({
    ...resources.connections.all(workspaceId ?? ""),
    enabled: Boolean(workspaceId),
  });
  const account = connections.data?.data.find((item) => item.id === providerId);
  const stored = useStore((state) => state.providerSettings[providerId]);
  const set = useStore((state) => state.setProviderSettings);
  const settings =
    stored?.type === "LINKEDIN" ? stored.settings : DEFAULT_LINKEDIN_SETTINGS;

  const page =
    account && isLinkedInPage(account.profileId, account.accountType);
  const issue = linkedInAudienceIssue(settings.visibility, Boolean(page));
  const id = `linkedin-audience-${providerId}`;
  const reshareId = `linkedin-reshare-${providerId}`;
  return (
    <div className="space-y-5">
      <div className="space-y-2">
        <Label htmlFor={id}>LinkedIn audience</Label>
        <select
          aria-describedby={id + "-hint"}
          className="min-h-11 w-full rounded-md border bg-background px-3 text-sm"
          disabled={!account || (page && !issue)}
          id={id}
          onChange={(event) => {
            const visibility = event.target.value;
            if (
              isLinkedInAudience(visibility) &&
              !linkedInAudienceIssue(visibility, Boolean(page))
            ) {
              set(providerId, {
                socialProviderId: providerId,
                type: "LINKEDIN",
                settings: { ...settings, visibility },
              });
            }
          }}
          value={settings.visibility}
        >
          {linkedInAudiences.map((value) => (
            <option
              disabled={Boolean(page) && value !== "PUBLIC"}
              key={value}
              value={value}
            >
              {linkedInAudienceLabels[value]}
            </option>
          ))}
        </select>
        <p
          className="text-muted-foreground text-sm"
          id={id + "-hint"}
          role={issue ? "alert" : undefined}
        >
          {account
            ? (issue ??
              (page
                ? "LinkedIn Page posts are public."
                : settings.visibility === "CONNECTIONS"
                  ? "Only your LinkedIn connections can see this post."
                  : settings.visibility === "LOGGED_IN"
                    ? "Anyone signed in to LinkedIn can see this post, including people outside your network."
                    : "Anyone can see this post."))
            : "Unable to confirm this account’s audience options."}
        </p>
      </div>
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-1">
          <Label htmlFor={reshareId}>Disable resharing</Label>
          <p className="text-muted-foreground text-sm" id={`${reshareId}-hint`}>
            Prevent people from reposting this post on LinkedIn. Your audience
            settings still apply.
          </p>
        </div>
        <Switch
          aria-describedby={`${reshareId}-hint`}
          checked={settings.disableResharing ?? false}
          disabled={!account}
          id={reshareId}
          onCheckedChange={(disableResharing) =>
            set(providerId, {
              socialProviderId: providerId,
              type: "LINKEDIN",
              settings: { ...settings, disableResharing },
            })
          }
        />
      </div>
      <LinkedInMentionEditor
        key={providerId}
        mentions={settings.mentions}
        onChange={(mentions) =>
          set(providerId, {
            socialProviderId: providerId,
            type: "LINKEDIN",
            settings: { ...settings, mentions },
          })
        }
        providerId={providerId}
      />
      {!(settings.card || settings.poll) && (
        <LinkedInReshareEditor
          onChange={(reshareOf) =>
            set(providerId, {
              socialProviderId: providerId,
              type: "LINKEDIN",
              settings: { ...settings, reshareOf },
            })
          }
          urn={settings.reshareOf}
        />
      )}
      {settings.reshareOf === undefined && !settings.poll && (
        <LinkCardEditor
          card={settings.card}
          platform="LinkedIn"
          setCard={(card) =>
            set(providerId, {
              socialProviderId: providerId,
              type: "LINKEDIN",
              settings: { ...settings, card },
            })
          }
        />
      )}
      {settings.reshareOf === undefined && !settings.card && (
        <PollEditor
          onChange={(poll) =>
            set(providerId, {
              socialProviderId: providerId,
              type: "LINKEDIN",
              settings: { ...settings, poll },
            })
          }
          platform="LinkedIn"
          poll={settings.poll}
        />
      )}
    </div>
  );
}
