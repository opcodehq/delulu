"use client";
import { DEFAULT_FACEBOOK_SETTINGS } from "@delulu/core/publishing/constants/settings";
import {
  facebookLinkIssue,
  facebookStoryIssue,
} from "@delulu/core/publishing/facebook";
import type { FullPostType } from "@delulu/core/publishing/post";
import { Button } from "@delulu/design-system/components/ui/button";
import { Input } from "@delulu/design-system/components/ui/input";
import { Label } from "@delulu/design-system/components/ui/label";
import { Switch } from "@delulu/design-system/components/ui/switch";
import { useStore } from "@/features/publishing/store";

export function FacebookSettingsDisplay({
  providerId,
  segments,
}: {
  providerId: string;
  segments: FullPostType["content"];
}) {
  const stored = useStore((state) => state.providerSettings[providerId]);
  const set = useStore((state) => state.setProviderSettings);
  const settings =
    stored?.type === "FACEBOOK" ? stored.settings : DEFAULT_FACEBOOK_SETTINGS;
  const update = (changes: Partial<typeof settings>) =>
    set(providerId, {
      socialProviderId: providerId,
      type: "FACEBOOK",
      settings: { ...settings, ...changes },
    });
  const issue =
    facebookStoryIssue(settings, segments) ??
    facebookLinkIssue(settings.destinationLink, segments);
  return (
    <div className="space-y-3">
      <div className="flex min-h-11 items-center justify-between gap-3">
        <Label htmlFor={`facebook-story-${providerId}`}>
          Publish as Story only
        </Label>
        <Switch
          checked={settings.shareToStory ?? false}
          id={`facebook-story-${providerId}`}
          onCheckedChange={(shareToStory) => update({ shareToStory })}
        />
      </div>
      <p className="text-muted-foreground text-sm">
        {settings.shareToStory
          ? "Use a single image up to 10 MB or a vertical 9:16 MP4 lasting 3–60 seconds. Stories are public and have no caption."
          : "Page posts are public. Add a link to a message without photos or videos."}
      </p>
      {settings.privacy !== "PUBLIC" && (
        <Button onClick={() => update({ privacy: "PUBLIC" })} type="button">
          Change audience to Public
        </Button>
      )}
      {(!settings.shareToStory || settings.destinationLink) && (
        <>
          <Label htmlFor={`facebook-link-${providerId}`}>Page link</Label>
          <Input
            aria-invalid={Boolean(issue)}
            id={`facebook-link-${providerId}`}
            onChange={(event) =>
              update({ destinationLink: event.target.value })
            }
            placeholder="https://example.com"
            type="url"
            value={settings.destinationLink ?? ""}
          />
        </>
      )}
      {issue && <p role="alert">{issue}</p>}
    </div>
  );
}
