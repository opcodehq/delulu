import { Input } from "@delulu/design-system/components/ui/input";
import { Label } from "@delulu/design-system/components/ui/label";
import { useStore } from "@/features/publishing/store";

export function FarcasterSettingsDisplay({
  providerId,
}: {
  providerId: string;
}) {
  const stored = useStore((state) => state.providerSettings[providerId]);
  const set = useStore((state) => state.setProviderSettings);
  const id = "farcaster-channel-" + providerId;
  return (
    <div className="space-y-3">
      <Label htmlFor={id}>Farcaster channel ID</Label>
      <Input
        aria-describedby={id + "-help"}
        autoCapitalize="none"
        className="min-h-11"
        id={id}
        onChange={(event) =>
          set(providerId, {
            type: "FARCASTER",
            socialProviderId: providerId,
            settings: {
              channelId: event.currentTarget.value.trim() || undefined,
            },
          })
        }
        spellCheck={false}
        value={
          stored?.type === "FARCASTER" ? (stored.settings.channelId ?? "") : ""
        }
      />
      <p className="text-muted-foreground text-sm" id={id + "-help"}>
        Leave blank to publish to the home feed. To post to a channel, enter its
        ID and make sure this account can post there.
      </p>
    </div>
  );
}
