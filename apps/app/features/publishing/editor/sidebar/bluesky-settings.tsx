"use client";
import {
  type BlueskyCard,
  blueskyLanguageIssue,
} from "@delulu/core/publishing/bluesky";
import { Input } from "@delulu/design-system/components/ui/input";
import { Label } from "@delulu/design-system/components/ui/label";
import { useStore } from "@/features/publishing/store";
import { LinkCardEditor } from "../../link-card";
import { BlueskyReference } from "./bluesky-reference";

export function BlueskySettingsDisplay({ providerId }: { providerId: string }) {
  const stored = useStore((state) => state.providerSettings[providerId]);
  const set = useStore((state) => state.setProviderSettings);
  const settings = stored?.type === "BLUESKY" ? stored.settings : {};
  const card = settings.card;
  function setCard(value?: BlueskyCard) {
    set(providerId, {
      type: "BLUESKY",
      socialProviderId: providerId,
      settings: { ...settings, card: value },
    });
  }
  const issue = blueskyLanguageIssue(settings.languages);
  const id = `bluesky-languages-${providerId}`;
  return (
    <div className="space-y-3">
      <Label htmlFor={id}>Post languages</Label>
      <Input
        aria-describedby={id + "-help"}
        aria-invalid={Boolean(issue)}
        defaultValue={settings.languages?.join(", ") ?? ""}
        id={id}
        onChange={(event) => {
          const text = event.currentTarget.value.trim();
          set(providerId, {
            type: "BLUESKY",
            socialProviderId: providerId,
            settings: {
              ...settings,
              languages: text
                ? text.split(",").map((tag) => tag.trim())
                : undefined,
            },
          });
        }}
        placeholder="en, hi, pt-BR"
      />
      <p className="text-muted-foreground text-sm" id={id + "-help"}>
        Enter up to three language tags separated by commas. They apply to every
        post in this thread.
      </p>
      {issue && (
        <p className="text-destructive text-sm" role="alert">
          {issue}
        </p>
      )}
      <LinkCardEditor card={card} platform="Bluesky" setCard={setCard} />
      <BlueskyReference
        onChange={(reference) =>
          set(providerId, {
            type: "BLUESKY",
            socialProviderId: providerId,
            settings: { ...settings, reference },
          })
        }
        providerId={providerId}
        value={settings.reference}
      />
    </div>
  );
}
