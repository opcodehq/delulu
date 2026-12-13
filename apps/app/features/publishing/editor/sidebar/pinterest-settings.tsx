"use client";

import { DEFAULT_PINTEREST_SETTINGS } from "@delulu/core/publishing/constants/settings";
import type { PinterestSettings } from "@delulu/core/publishing/post";
import { Input } from "@delulu/design-system/components/ui/input";
import { Label } from "@delulu/design-system/components/ui/label";
import { useStore } from "@/features/publishing/store";

import { PinterestDestinations } from "./pinterest-destinations";

const boardPattern = /^\d{1,64}$/;
const fields = [
  {
    key: "boardId",
    label: "Board ID",
    description: "Required. Your Pin is published only to this board.",
  },
  {
    key: "boardSectionId",
    label: "Board section ID",
    description: "Optional section within the selected board.",
  },
  {
    key: "destinationLink",
    label: "Destination link",
    description: "Optional website opened when someone clicks your Pin.",
  },
] as const;

export function PinterestSettingsDisplay({
  providerId,
}: {
  providerId: string;
}) {
  const setProviderSettings = useStore((state) => state.setProviderSettings);
  const stored = useStore((state) => state.providerSettings[providerId]);
  const settings =
    stored?.type === "PINTEREST" ? stored.settings : DEFAULT_PINTEREST_SETTINGS;
  const update = (changes: Partial<PinterestSettings>) =>
    setProviderSettings(providerId, {
      socialProviderId: providerId,
      type: "PINTEREST",
      settings: { ...settings, ...changes },
    });

  return (
    <div className="space-y-5">
      {fields.map((field) => {
        const id = `pinterest-${field.key}-${providerId}`;
        const choose = (value: string) =>
          update(
            field.key === "boardId" && value !== settings.boardId
              ? { boardId: value, boardSectionId: undefined }
              : { [field.key]: value }
          );
        return (
          <div className="space-y-2" key={field.key}>
            <Label htmlFor={id}>{field.label}</Label>
            <Input
              aria-describedby={`${id}-description`}
              id={id}
              inputMode={field.key === "destinationLink" ? "url" : "numeric"}
              onChange={(event) => choose(event.target.value)}
              type={field.key === "destinationLink" ? "url" : "text"}
              value={settings[field.key] ?? ""}
            />
            <p
              className="text-muted-foreground text-sm"
              id={`${id}-description`}
            >
              {field.description}
            </p>
            {field.key === "boardId" && (
              <PinterestDestinations
                onChoose={choose}
                providerId={providerId}
                selected={settings.boardId}
              />
            )}
            {field.key === "boardSectionId" &&
              settings.boardId &&
              boardPattern.test(settings.boardId) && (
                <PinterestDestinations
                  boardId={settings.boardId}
                  onChoose={choose}
                  providerId={providerId}
                  selected={settings.boardSectionId}
                />
              )}
          </div>
        );
      })}
    </div>
  );
}
