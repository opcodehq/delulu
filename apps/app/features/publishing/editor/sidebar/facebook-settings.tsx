"use client";
import { DEFAULT_FACEBOOK_SETTINGS } from "@delulu/core/publishing/constants/settings";
import { facebookLinkIssue } from "@delulu/core/publishing/facebook";
import { Button } from "@delulu/design-system/components/ui/button";
import { Input } from "@delulu/design-system/components/ui/input";
import { Label } from "@delulu/design-system/components/ui/label";
import { useStore } from "@/features/publishing/store";

export function FacebookSettingsDisplay({
  providerId,
  segments,
}: {
  providerId: string;
  segments: readonly { readonly media: readonly unknown[] }[];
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
  const issue = facebookLinkIssue(settings.destinationLink, segments);
  return (
    <div className="space-y-3">
      <p className="text-muted-foreground text-sm">
        Page posts are public. Add a link to a message without photos or videos.
      </p>
      {settings.privacy !== "PUBLIC" && (
        <Button onClick={() => update({ privacy: "PUBLIC" })} type="button">
          Change audience to Public
        </Button>
      )}
      <Label htmlFor={`facebook-link-${providerId}`}>Page link</Label>
      <Input
        aria-invalid={Boolean(issue)}
        id={`facebook-link-${providerId}`}
        onChange={(event) => update({ destinationLink: event.target.value })}
        placeholder="https://example.com"
        type="url"
        value={settings.destinationLink ?? ""}
      />
      {issue && <p role="alert">{issue}</p>}
    </div>
  );
}
