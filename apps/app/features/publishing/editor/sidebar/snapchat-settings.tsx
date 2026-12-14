"use client";
import { spotlightLocale } from "@delulu/core/publishing/snapchat";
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
  const invalid = !spotlightLocale.test(locale);
  const id = "snapchat-locale-" + providerId;
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>Spotlight locale</Label>
      <Input
        aria-describedby={id + (invalid ? "-error" : "-help")}
        aria-invalid={invalid}
        id={id}
        maxLength={5}
        onChange={(event) =>
          update(providerId, {
            type: "SNAPCHAT",
            socialProviderId: providerId,
            settings: { locale: event.target.value },
          })
        }
        pattern={spotlightLocale.source}
        value={locale}
      />
      {invalid && (
        <p className="font-medium text-sm" id={id + "-error"} role="alert">
          Use a locale like fr_CA with an underscore and an uppercase country
          code.
        </p>
      )}
      <p className="text-muted-foreground text-sm" id={id + "-help"}>
        {!invalid && "Enter the language and country, such as en_US or fr_CA. "}
        Spotlight posts are public.
      </p>
    </div>
  );
}
