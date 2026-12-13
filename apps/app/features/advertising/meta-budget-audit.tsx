"use client";
import {
  type createMetaConsentClient,
  type MetaBudgetHistory,
  runEffect,
} from "@delulu/client";
import { Button } from "@delulu/design-system/components/ui/button";
import { useState } from "react";
import { ApprovalRecord } from "./approval-record";

export function MetaBudgetAudit({
  client,
  workspaceId,
  campaign,
  matchesCampaign,
  validDecision,
  disabled,
}: {
  client: ReturnType<typeof createMetaConsentClient>;
  workspaceId: string;
  campaign: Pick<MetaBudgetHistory, "accountId" | "grantId" | "revision">;
  matchesCampaign: (value: MetaBudgetHistory) => boolean;
  validDecision: (row: MetaBudgetHistory["entries"][number]) => boolean;
  disabled: boolean;
}) {
  const [page, setPage] = useState<MetaBudgetHistory>();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  async function load(after?: string) {
    if (pending || disabled) {
      return;
    }
    setPending(true);
    setPage(undefined);
    setFailed(false);
    try {
      const result = await runEffect(
        client.auditMetaBudget({
          params: { workspaceId },
          payload: { ...campaign, ...(after ? { after } : {}) },
        })
      );
      const ids = result.entries.map((row) => row.approvalId);
      if (
        !(matchesCampaign(result) && result.entries.every(validDecision)) ||
        new Set(ids).size !== ids.length ||
        (after && ids.includes(after)) ||
        (result.nextCursor && ids.at(-1) !== result.nextCursor)
      ) {
        throw new Error("Unexpected approval history");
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
      <Button
        className="min-h-11"
        disabled={pending || disabled}
        onClick={() => load()}
        variant="outline"
      >
        {pending ? "Loading approvals…" : "Approval history"}
      </Button>
      {failed && (
        <p role="alert">
          Couldn’t verify this campaign’s approval history. Try again.
        </p>
      )}
      {page && (
        <>
          <Button
            className="min-h-11"
            onClick={() => setPage(undefined)}
            variant="ghost"
          >
            Hide history
          </Button>
          {page.entries.length === 0 && <p>No records for this campaign.</p>}
          <ul className="space-y-2 break-words">
            {page.entries.map((row) => (
              <li className="border-t pt-2" key={row.approvalId}>
                <ApprovalRecord
                  amount={
                    row.lifetimeBudgetMinor +
                    " " +
                    row.currency +
                    " minor units"
                  }
                  row={row}
                />
              </li>
            ))}
          </ul>
          {page.nextCursor && (
            <Button
              className="min-h-11"
              disabled={disabled}
              onClick={() => load(page.nextCursor ?? undefined)}
              variant="outline"
            >
              Older approvals
            </Button>
          )}
        </>
      )}
    </div>
  );
}
