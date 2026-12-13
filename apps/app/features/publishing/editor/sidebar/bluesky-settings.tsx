"use client";
import {
  type BlueskyCard,
  blueskyLanguageIssue,
} from "@delulu/core/publishing/bluesky";
import { Button } from "@delulu/design-system/components/ui/button";
import { Input } from "@delulu/design-system/components/ui/input";
import { Label } from "@delulu/design-system/components/ui/label";
import { useStore } from "@/features/publishing/store";
import { BlueskyCardPreview } from "../../bluesky-post-link";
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
      {card ? (
        <fieldset className="space-y-3">
          <legend className="font-medium text-sm">
            Link card for the first post
          </legend>
          {(
            [
              ["uri", "Card URL"],
              ["title", "Card title"],
              ["description", "Card description (optional)"],
            ] as const
          ).map(([key, label]) => (
            <div className="space-y-2" key={key}>
              <Label htmlFor={id + key}>{label}</Label>
              <Input
                id={id + key}
                onChange={(event) =>
                  setCard({ ...card, [key]: event.currentTarget.value })
                }
                type={key === "uri" ? "url" : "text"}
                value={card[key] ?? ""}
              />
            </div>
          ))}
          <BlueskyCardPreview card={card} />
          <Button
            className="min-h-11"
            onClick={() => setCard()}
            type="button"
            variant="outline"
          >
            Remove link card
          </Button>
        </fieldset>
      ) : (
        <Button
          className="min-h-11"
          onClick={() => setCard({ uri: "", title: "" })}
          type="button"
          variant="outline"
        >
          Add link card
        </Button>
      )}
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
