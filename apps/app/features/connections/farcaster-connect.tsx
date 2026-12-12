"use client";
import { Button } from "@delulu/design-system/components/ui/button";
import { Input } from "@delulu/design-system/components/ui/input";
import { SocialIcon } from "@delulu/design-system/components/ui/social-icon";
import { useState } from "react";
import { useApiClient } from "@/shell/providers/api-client";
import { useWorkspaceSelection } from "@/shell/providers/workspace";
import { useMutationAtom } from "@/shell/state/resources";

export function FarcasterConnect() {
  const { workspaceId } = useWorkspaceSelection();
  const { resources } = useApiClient();
  const connect = useMutationAtom(
    resources.connections.connectFarcaster(workspaceId ?? "")
  );
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!open) {
    return (
      <Button
        className="justify-start gap-3"
        disabled={!workspaceId}
        onClick={() => setOpen(true)}
        size="content"
        variant="outline"
      >
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-purple-600">
          <SocialIcon className="text-white" size="md" type="FARCASTER" />
        </div>
        <div className="flex flex-col items-start">
          <span className="font-medium">Farcaster</span>
          <span className="text-muted-foreground text-sm">
            Connect an approved Neynar signer
          </span>
        </div>
      </Button>
    );
  }
  return (
    <form
      className="grid gap-3 rounded-lg border p-4"
      key={workspaceId}
      onSubmit={async (event) => {
        event.preventDefault();
        if (!workspaceId || connect.isPending) {
          return;
        }
        const data = new FormData(event.currentTarget);
        setFailed(false);
        try {
          const { fid } = await connect.mutateAsync({
            apiKey: String(data.get("apiKey")).trim(),
            signerUuid: String(data.get("signerUuid")).trim(),
          });
          window.location.assign(
            "/socials?success=true&provider=farcaster#profileId=" +
              encodeURIComponent(fid)
          );
        } catch {
          setFailed(true);
        }
      }}
    >
      <p className="text-sm">
        Use the Neynar app that owns your approved Farcaster signer.
      </p>
      <label htmlFor="farcaster-key">Neynar API key</label>
      <Input
        autoComplete="off"
        id="farcaster-key"
        maxLength={512}
        name="apiKey"
        required
        type="password"
      />
      <label htmlFor="farcaster-signer">Signer UUID</label>
      <Input
        autoComplete="off"
        id="farcaster-signer"
        maxLength={36}
        name="signerUuid"
        required
        type="password"
      />
      {failed && (
        <p role="alert">
          Could not connect Farcaster. Check signer approval, API key and
          workspace ownership.
        </p>
      )}
      <div className="flex gap-2">
        <Button disabled={connect.isPending || !workspaceId} type="submit">
          Connect Farcaster
        </Button>
        <Button
          disabled={connect.isPending}
          onClick={() => {
            setOpen(false);
            setFailed(false);
          }}
          type="button"
          variant="outline"
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}
