"use client";

import {
  type createMetaConsentClient,
  type MetaDelivery,
  type MetaHistory,
  runEffect,
} from "@delulu/client";
import { Button } from "@delulu/design-system/components/ui/button";
import { useState } from "react";
import type { SavedAccount } from "./linked-accounts";
import { MetaBudgetControls } from "./meta-budget-controls";

export function deliveryMessage(state: MetaDelivery) {
  switch (state.phase) {
    case "paused":
      return (
        "Campaign " +
        state.campaignId +
        " was confirmed paused on " +
        new Date(state.confirmedAt).toLocaleString() +
        "."
      );
    case "previewed":
      return "This draft has only been validated.";
    case "creating":
      return "Creation is in progress. Check history again before taking further action.";
    case "uncertain":
      return "Creation is unconfirmed. Check Meta Ads Manager before submitting another draft.";
    default:
      return "Unknown campaign status.";
  }
}

export function MetaCampaignHistory({
  account,
  client,
  workspaceId,
}: {
  account: SavedAccount;
  client: ReturnType<typeof createMetaConsentClient>;
  workspaceId: string;
}) {
  const [history, setHistory] = useState<MetaHistory>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const params = { workspaceId };
  const payload = { accountId: account.id, grantId: account.grantId };
  async function refresh(after?: string, revision?: string) {
    if (busy) {
      return;
    }
    setBusy(true);
    setError("");
    try {
      if (revision) {
        const state = await runEffect(
          client.reconcileMetaCampaign({
            params,
            payload: { ...payload, revision },
          })
        );
        if (
          state.accountId !== account.id ||
          state.grantId !== account.grantId ||
          state.revision !== revision
        ) {
          throw new Error("Campaign mismatch");
        }
        setHistory(
          (previous) =>
            previous && {
              ...previous,
              items: previous.items.map((item) =>
                item.state.revision === revision ? { ...item, state } : item
              ),
            }
        );
        return;
      }
      const result = await runEffect(
        client.metaCampaignHistory({
          params,
          payload: { ...payload, ...(after ? { after } : {}) },
        })
      );
      if (
        result.items.some(
          ({ state, currency }) =>
            state.accountId !== account.id ||
            state.grantId !== account.grantId ||
            currency !== account.currency
        )
      ) {
        throw new Error("Account mismatch");
      }
      setHistory(result);
    } catch {
      setHistory(undefined);
      setError(
        "Couldn’t verify campaign history. Check Meta Ads Manager before submitting another draft."
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <section
      aria-label={"Campaign history for " + account.name}
      className="space-y-2"
    >
      <Button
        className="min-h-11"
        disabled={busy}
        onClick={() => refresh()}
        variant="outline"
      >
        {history ? "Refresh campaign history" : "Campaign history"}
      </Button>
      {error && <p role="alert">{error}</p>}
      {history && (
        <>
          {!history.items.length && (
            <p>No campaign submissions for this connection.</p>
          )}
          <ul className="space-y-3 text-sm">
            {history.items.map(
              ({ state, name, lifetimeBudgetMinor, currency, requestedAt }) => (
                <li className="break-words" key={state.revision}>
                  <strong>{name}</strong> ·{" "}
                  {new Date(requestedAt).toLocaleString()}
                  <p>
                    Lifetime budget of {lifetimeBudgetMinor} {currency} minor
                    units
                  </p>
                  <p>{deliveryMessage(state)}</p>
                  {state.phase === "paused" && (
                    <MetaBudgetControls
                      account={account}
                      busy={busy}
                      client={client}
                      key={state.campaignId}
                      lifetimeBudgetMinor={lifetimeBudgetMinor}
                      name={name}
                      state={state}
                      workspaceId={workspaceId}
                    />
                  )}
                  {(state.phase === "uncertain" ||
                    state.phase === "creating") && (
                    <Button
                      className="min-h-11"
                      disabled={busy}
                      onClick={() => refresh(undefined, state.revision)}
                      variant="outline"
                    >
                      Check creation status
                    </Button>
                  )}
                </li>
              )
            )}
          </ul>
          {history.nextCursor && (
            <Button
              className="min-h-11"
              disabled={busy}
              onClick={() => refresh(history.nextCursor ?? undefined)}
              variant="outline"
            >
              Older submissions
            </Button>
          )}
        </>
      )}
    </section>
  );
}
