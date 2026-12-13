"use client";

import {
  type createGoogleAdsClient,
  runEffect,
  type SearchState,
  type SpendAudit,
} from "@delulu/client";
import { Button } from "@delulu/design-system/components/ui/button";
import { useState } from "react";
import { formatBudget, sameCampaign } from "./google-budget";

type Campaign = Extract<SearchState, { campaignId: string }>;
export function GoogleSpendAudit({
  client,
  workspaceId,
  state,
}: {
  client: ReturnType<typeof createGoogleAdsClient>;
  workspaceId: string;
  state: Campaign;
}) {
  const [page, setPage] = useState<SpendAudit>();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  async function load(kind: SpendAudit["kind"], after?: string) {
    setPending(true);
    setFailed(false);
    setPage(undefined);
    try {
      const { customerId, grantId, revision } = state;
      const result = await runEffect(
        client.auditGoogleSpend({
          params: { workspaceId },
          payload: {
            customerId,
            grantId,
            revision,
            kind,
            ...(after ? { after } : {}),
          },
        })
      );
      if (
        result.kind !== kind ||
        !sameCampaign(state, result) ||
        (result.kind === "approvals" &&
          result.entries.some((row) => !sameCampaign(state, row))) ||
        (after && result.nextCursor === after)
      ) {
        throw new Error("Unexpected audit page");
      }
      setPage(result);
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  }
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <Button
          className="min-h-11"
          disabled={pending}
          onClick={() => load("approvals")}
          variant="outline"
        >
          Approval history
        </Button>
        <Button
          className="min-h-11"
          disabled={pending}
          onClick={() => load("changes")}
          variant="outline"
        >
          Activation and pause history
        </Button>
        {page && (
          <Button
            className="min-h-11"
            onClick={() => setPage(undefined)}
            variant="ghost"
          >
            Hide history
          </Button>
        )}
      </div>
      {pending && <output>Loading campaign history…</output>}
      {failed && (
        <p role="alert">Couldn’t verify this campaign’s history. Try again.</p>
      )}
      {page && (
        <div className="space-y-2 text-sm">
          <p className="font-medium">
            {page.kind === "approvals"
              ? "Recorded spend approvals"
              : "Recorded campaign changes"}
          </p>
          {page.entries.length === 0 && <p>No records for this campaign.</p>}
          <ul className="space-y-2 break-words">
            {page.kind === "approvals"
              ? page.entries.map((row) => (
                  <li key={row.approvalId}>
                    <p>
                      {row.currency} {formatBudget(row.totalBudgetMicros)} ·{" "}
                      {row.status}
                    </p>
                    <p>
                      Approved by {row.approvedBy} on{" "}
                      {new Date(row.approvedAt).toLocaleString()}
                    </p>
                    {row.revokedAt ? (
                      <p>
                        Revoked by {row.revokedBy} on{" "}
                        {new Date(row.revokedAt).toLocaleString()}
                      </p>
                    ) : row.usedAt ? (
                      <p>Used on {new Date(row.usedAt).toLocaleString()}</p>
                    ) : (
                      <p>
                        Approval deadline ·{" "}
                        {new Date(row.expiresAt).toLocaleString()}
                      </p>
                    )}
                    <p>Approval ID · {row.approvalId}</p>
                  </li>
                ))
              : page.entries.map((row) => (
                  <li key={row.changeId}>
                    <p>
                      {row.desiredStatus === "ENABLED" ? "Activation" : "Pause"}{" "}
                      requested by {row.requestedBy} on{" "}
                      {new Date(row.requestedAt).toLocaleString()}
                    </p>
                    <p>
                      {row.confirmedAt
                        ? "Confirmed by " +
                          row.confirmedBy +
                          " on " +
                          new Date(row.confirmedAt).toLocaleString()
                        : "No confirmation recorded"}
                    </p>
                    <p>Change ID · {row.changeId}</p>
                    {row.approvalId && <p>Approval ID · {row.approvalId}</p>}
                  </li>
                ))}
          </ul>
          {page.nextCursor && (
            <Button
              className="min-h-11"
              onClick={() => load(page.kind, page.nextCursor ?? undefined)}
              variant="outline"
            >
              Older records
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
