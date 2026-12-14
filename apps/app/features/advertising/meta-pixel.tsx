"use client";

import {
  type createMetaConsentClient,
  type MetaPixelLinkRecord,
  runEffect,
} from "@delulu/client";
import { Button } from "@delulu/design-system/components/ui/button";
import { useState } from "react";
import { ConversionDelivery } from "./conversion-delivery";
import type { SavedAccount } from "./linked-accounts";

export function MetaPixel({
  client,
  account,
  workspaceId,
}: {
  client: ReturnType<typeof createMetaConsentClient>;
  account: SavedAccount;
  workspaceId: string;
}) {
  const [pixel, setPixel] = useState<MetaPixelLinkRecord>();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  async function review(remove?: MetaPixelLinkRecord) {
    if (busy) {
      return;
    }
    setBusy(true);
    setConfirm(false);
    setPixel(undefined);
    setError("");
    setMessage("");
    const params = { workspaceId };
    try {
      if (remove) {
        const { revoked } = await runEffect(
          client.revokeMetaPixel({ params, payload: remove })
        );
        if (revoked) {
          setMessage("Pixel disconnected.");
        } else {
          setError("The pixel connection changed. Review it again.");
        }
        return;
      }
      const payload = { accountId: account.id, grantId: account.grantId };
      const link = await runEffect(client.metaPixelStatus({ params, payload }));
      if (!link) {
        setMessage("No pixel connected.");
      } else if (
        link.grantId === payload.grantId &&
        link.accountId === payload.accountId
      ) {
        setPixel(link);
      } else {
        setError("The pixel connection changed. Review it again.");
      }
    } catch {
      setError(
        remove
          ? "Couldn’t confirm the disconnect. Review the connected pixel before trying again."
          : "Couldn’t verify the connected pixel. Try again."
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-label="Meta pixel" className="space-y-2">
      {!confirm && (
        <Button
          className="min-h-11"
          disabled={busy}
          onClick={() => review()}
          variant="outline"
        >
          Review connected pixel
        </Button>
      )}
      {busy && <output className="block">Checking pixel connection…</output>}
      {message && <output className="block">{message}</output>}
      {error && <p role="alert">{error}</p>}
      {pixel && (
        <>
          <p className="break-all font-medium">Pixel {pixel.pixelId}</p>
          {confirm ? (
            <>
              <p>
                Disconnect this pixel from {account.name}? This stops new server
                events from this connection. Campaigns will keep running.
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  className="min-h-11"
                  onClick={() => review(pixel)}
                  variant="destructive"
                >
                  Confirm pixel disconnect
                </Button>
                <Button
                  className="min-h-11"
                  onClick={() => setConfirm(false)}
                  variant="outline"
                >
                  Keep pixel
                </Button>
              </div>
            </>
          ) : (
            <>
              <ConversionDelivery
                destination={{ provider: "Meta", client, selection: pixel }}
                key={pixel.pixelRevision}
                workspaceId={workspaceId}
              />
              <Button
                className="min-h-11"
                onClick={() => setConfirm(true)}
                variant="outline"
              >
                Disconnect pixel
              </Button>
            </>
          )}
        </>
      )}
    </section>
  );
}
