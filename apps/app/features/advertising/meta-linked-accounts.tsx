"use client";

import {
  type createMetaConsentClient,
  type LinkedMetaPage,
  runEffect,
} from "@delulu/client";
import { Button } from "@delulu/design-system/components/ui/button";
import { useState } from "react";

type Account = LinkedMetaPage["accounts"][number];
export function MetaLinkedAccounts({
  client,
  workspaceId,
}: {
  client: ReturnType<typeof createMetaConsentClient>;
  workspaceId: string;
}) {
  const [page, setPage] = useState<LinkedMetaPage>();
  const [confirm, setConfirm] = useState<Account>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const params = { workspaceId };
  async function review(after?: string, remove?: Account) {
    if (busy) {
      return;
    }
    setBusy(true);
    setConfirm(undefined);
    setMessage("");
    try {
      if (remove) {
        const { disconnected } = await runEffect(
          client.disconnect({
            params,
            payload: { accountId: remove.id, grantId: remove.grantId },
          })
        );
        setMessage(
          disconnected
            ? "Account disconnected."
            : "The connection changed. Review the current accounts."
        );
      }
      setPage(await runEffect(client.linked({ params, payload: { after } })));
    } catch {
      setPage(undefined);
      setMessage(
        "Couldn’t verify these connections. Refresh before trying again."
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-label="Saved ad accounts" className="space-y-3 border-t pt-4">
      <Button
        className="min-h-11"
        disabled={busy}
        onClick={() => review()}
        variant="outline"
      >
        {page ? "Refresh accounts" : "Review saved accounts"}
      </Button>
      {message && <output className="block">{message}</output>}
      {page?.accounts.length === 0 && <p>No saved ad accounts.</p>}
      {page && (
        <ul className="space-y-4">
          {page.accounts.map((item) => (
            <li className="space-y-2" key={item.id}>
              <p className="break-words font-medium">
                {item.name} · {item.id}
              </p>
              <p className="text-muted-foreground text-sm">
                {item.currency} · {item.timeZone} ·{" "}
                {item.access === "connected"
                  ? "Authorization expires " +
                    new Date(item.expiresAt).toLocaleString()
                  : item.access === "expired"
                    ? "Authorization expired"
                    : "App retired"}
              </p>
              {confirm?.id === item.id ? (
                <>
                  <p>
                    Disconnect {item.name} from this workspace? This leaves your
                    campaigns running and keeps your permissions at Meta.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      className="min-h-11"
                      disabled={busy}
                      onClick={() => review(undefined, item)}
                      variant="destructive"
                    >
                      Confirm disconnect
                    </Button>
                    <Button
                      className="min-h-11"
                      disabled={busy}
                      onClick={() => setConfirm(undefined)}
                      variant="outline"
                    >
                      Keep account
                    </Button>
                  </div>
                </>
              ) : (
                <Button
                  aria-label={"Disconnect " + item.name}
                  className="min-h-11"
                  disabled={busy}
                  onClick={() => setConfirm(item)}
                  variant="outline"
                >
                  Disconnect
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {page?.nextCursor && (
        <Button
          className="min-h-11"
          disabled={busy}
          onClick={() => review(page.nextCursor ?? undefined)}
          variant="outline"
        >
          Next accounts
        </Button>
      )}
    </section>
  );
}
