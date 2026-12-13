"use client";
import {
  type createGoogleAdsClient,
  runEffect,
  type SearchHistory,
  type SearchState,
} from "@delulu/client";
import { Button } from "@delulu/design-system/components/ui/button";
import { useState } from "react";
import { GoogleSearchControls } from "./google-search-controls";
import { GoogleSpendAudit } from "./google-spend-audit";
import type { SavedAccount } from "./linked-accounts";

export function campaignMessage(state: SearchState) {
  switch (state.phase) {
    case "paused":
      return (
        "Campaign " +
        state.campaignId +
        " confirmed paused on " +
        new Date(state.confirmedAt).toLocaleString() +
        "."
      );
    case "enabled":
      return (
        "Campaign " +
        state.campaignId +
        " confirmed enabled on " +
        new Date(state.confirmedAt).toLocaleString() +
        "."
      );
    case "activating":
      return "Activation in progress. Refresh submitted campaigns to check again.";
    case "pausing":
      return "Pause in progress. Refresh submitted campaigns to check again.";
    case "activation_uncertain":
      return "Activation unconfirmed. This campaign may be running.";
    case "pause_uncertain":
      return "Pause unconfirmed. This campaign may still be running.";
    case "creating":
      return "Creation in progress. Refresh submitted campaigns to check again.";
    case "uncertain":
      return "Creation unconfirmed. Check Google before taking further action.";
    default:
      return "No submission recorded. Validate the draft again.";
  }
}

export function GoogleSearchHistory({
  client,
  workspaceId,
  account,
}: {
  client: ReturnType<typeof createGoogleAdsClient>;
  workspaceId: string;
  account: SavedAccount;
}) {
  const [page, setPage] = useState<SearchHistory>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const params = { workspaceId };
  const selection = { customerId: account.id, grantId: account.grantId };
  function matches(state: SearchState) {
    return state.customerId === account.id && state.grantId === account.grantId;
  }
  async function load(after?: string) {
    if (busy) {
      return;
    }
    setBusy(true);
    setError("");
    try {
      const history = await runEffect(
        client.searchHistory({
          params,
          payload: after ? { ...selection, after } : selection,
        })
      );
      if (!history.entries.every((entry) => matches(entry.state))) {
        throw new Error("Unexpected account");
      }
      setPage(history);
    } catch {
      setPage(undefined);
      setError("Couldn’t read submitted campaigns. Try refreshing.");
    } finally {
      setBusy(false);
    }
  }
  async function change(revision: string, run: () => Promise<SearchState>) {
    if (!page || busy) {
      return;
    }
    setBusy(true);
    setError("");
    try {
      const state = await run();
      if (!matches(state) || state.revision !== revision) {
        throw new Error("Unexpected campaign");
      }
      setPage({
        ...page,
        entries: page.entries.map((entry) =>
          entry.state.revision === revision ? { ...entry, state } : entry
        ),
      });
      if (state.phase === "uncertain") {
        setError(
          "Google could not confirm an exact match. The request remains unconfirmed."
        );
      }
    } catch {
      setPage(undefined);
      setError(
        "Couldn’t confirm the campaign status. Review submitted campaigns before retrying."
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-label="Search campaign history" className="mt-3 space-y-3">
      <Button
        className="min-h-11"
        disabled={busy}
        onClick={() => load()}
        variant="outline"
      >
        {page ? "Refresh submitted campaigns" : "View submitted campaigns"}
      </Button>
      {error && <p role="alert">{error}</p>}
      {page?.entries.length === 0 && (
        <p>No campaigns submitted through this connection.</p>
      )}
      {page && (
        <ul className="space-y-3">
          {page.entries.map(({ state, name, requestedAt }) => (
            <li className="space-y-1 break-words" key={state.revision}>
              <p>
                {name} · {new Date(requestedAt).toLocaleString()}
              </p>
              <output className="block">{campaignMessage(state)}</output>
              {state.phase === "uncertain" && (
                <Button
                  className="min-h-11"
                  disabled={busy}
                  onClick={() =>
                    change(state.revision, () =>
                      runEffect(
                        client.reconcileSearch({
                          params,
                          payload: { ...selection, revision: state.revision },
                        })
                      )
                    )
                  }
                  variant="outline"
                >
                  Check Google
                </Button>
              )}
              {"campaignId" in state && (
                <GoogleSearchControls
                  account={account}
                  busy={busy}
                  change={(run) => change(state.revision, run)}
                  client={client}
                  key={state.phase + state.campaignId + requestedAt}
                  name={name}
                  state={state}
                  workspaceId={workspaceId}
                />
              )}
              {"campaignId" in state && (
                <GoogleSpendAudit
                  client={client}
                  key={[
                    workspaceId,
                    state.grantId,
                    state.revision,
                    state.phase,
                  ].join("/")}
                  state={state}
                  workspaceId={workspaceId}
                />
              )}
            </li>
          ))}
        </ul>
      )}
      {page?.nextCursor && (
        <Button
          className="min-h-11"
          disabled={busy}
          onClick={() => load(page.nextCursor ?? undefined)}
          variant="outline"
        >
          Older submissions
        </Button>
      )}
    </section>
  );
}
