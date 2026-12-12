"use client";
import { Input } from "@delulu/design-system/components/ui/input";
import { Label } from "@delulu/design-system/components/ui/label";
import { useStore } from "@/features/publishing/store";

export function SnapchatSettingsDisplay({
  providerId,
}: {
  providerId: string;
}) {
  const stored = useStore((state) => state.providerSettings[providerId]);
  const update = useStore((state) => state.setProviderSettings);
  const locale = stored?.type === "SNAPCHAT" ? stored.settings.locale : "en_US";
  const id = "snapchat-locale-" + providerId;
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>Spotlight locale</Label>
      <Input
        aria-describedby={id + "-help"}
        id={id}
        maxLength={5}
        onChange={(event) =>
          update(providerId, {
            type: "SNAPCHAT",
            socialProviderId: providerId,
            settings: { locale: event.target.value },
          })
        }
        pattern="[a-z]{2}_[A-Z]{2}"
        value={locale}
      />
      <p className="text-muted-foreground text-sm" id={id + "-help"}>
        Enter the language and country, such as en_US or fr_CA. Spotlight posts
        are public.
      </p>
    </div>
  );
}
