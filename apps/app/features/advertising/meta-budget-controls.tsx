"use client";

import {
  type BudgetReview,
  type createMetaConsentClient,
  type MetaDelivery,
  runEffect,
} from "@delulu/client";
import { Button } from "@delulu/design-system/components/ui/button";
import { useState } from "react";
import { useApprovalStatus, validApproval } from "./approval-status";
import type { SavedAccount } from "./linked-accounts";
import { MetaBudgetAudit } from "./meta-budget-audit";
import { categories, objectives } from "./meta-campaign-labels";

type Paused = Extract<MetaDelivery, { phase: "paused" }>;
type Decision = NonNullable<BudgetReview["latest"]>;

export function MetaBudgetControls({
  state,
  account,
  name,
  lifetimeBudgetMinor,
  workspaceId,
  client,
  busy,
}: {
  state: Paused;
  account: SavedAccount;
  name: string;
  lifetimeBudgetMinor: string;
  workspaceId: string;
  client: ReturnType<typeof createMetaConsentClient>;
  busy: boolean;
}) {
  const [review, setReview] = useState<BudgetReview>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const disabled = busy || pending;
  const params = { workspaceId };
  const key = {
    accountId: account.id,
    grantId: account.grantId,
    revision: state.revision,
  };
  function matchesCampaign(
    result: Pick<
      BudgetReview,
      "accountId" | "grantId" | "campaignId" | "revision"
    >
  ) {
    return (
      result.accountId === key.accountId &&
      result.grantId === key.grantId &&
      result.revision === key.revision &&
      result.campaignId === state.campaignId
    );
  }
  function matchesTerms(value: Decision | BudgetReview["draft"]) {
    return (
      value.accountId === key.accountId &&
      value.grantId === key.grantId &&
      value.currency === account.currency &&
      value.lifetimeBudgetMinor === lifetimeBudgetMinor
    );
  }
  function validDecision(value: Decision) {
    return (
      matchesCampaign(value) && matchesTerms(value) && validApproval(value)
    );
  }
  async function decide(action: "review" | "approve" | "revoke") {
    if (disabled) {
      return;
    }
    setPending(true);
    setError(false);
    try {
      if (action === "review") {
        const result = await runEffect(
          client.reviewMetaBudget({ params, payload: key })
        );
        if (
          !(matchesCampaign(result) && matchesTerms(result.draft)) ||
          result.draft.name !== name ||
          result.timeZone !== account.timeZone ||
          (result.latest && !validDecision(result.latest))
        ) {
          throw new Error("Budget mismatch");
        }
        setReview(result);
        return;
      }
      if (!review) {
        return;
      }
      const approvalId =
        action === "approve" ? crypto.randomUUID() : review.latest?.approvalId;
      if (!approvalId) {
        throw new Error("Missing decision");
      }
      const latest =
        action === "approve"
          ? await runEffect(
              client.approveMetaBudget({
                params,
                payload: {
                  ...key,
                  approvalId,
                  campaignId: state.campaignId,
                  currency: account.currency,
                  lifetimeBudgetMinor,
                  action: "APPROVE_BUDGET",
                },
              })
            )
          : await runEffect(
              client.revokeMetaBudget({
                params,
                payload: { ...key, approvalId, action: "REVOKE_BUDGET" },
              })
            );
      if (
        !validDecision(latest) ||
        latest.approvalId !== approvalId ||
        (action === "revoke" && latest.status === "approved")
      ) {
        throw new Error("Decision mismatch");
      }
      setReview({ ...review, latest });
    } catch {
      setReview(undefined);
      setError(true);
    } finally {
      setPending(false);
    }
  }
  const latest = review?.latest;
  const status = useApprovalStatus(latest);
  return (
    <div className="mt-2 space-y-2">
      <Button
        className="min-h-11"
        disabled={disabled}
        onClick={() => decide("review")}
        variant="outline"
      >
        {pending
          ? "Checking budget…"
          : review
            ? "Refresh budget"
            : "Review budget"}
      </Button>
      {error && (
        <p role="alert">
          Couldn’t verify this decision. Review the budget again before
          continuing.
        </p>
      )}
      {review && (
        <div className="space-y-2 rounded-md border p-3">
          <p>
            {objectives[review.draft.objective]} · {review.timeZone}
          </p>
          <p>
            {review.draft.categories
              .map((category) => categories[category])
              .join(", ")}{" "}
            {review.draft.categoryCountries.join(", ")}
          </p>
          <p>
            Approving {lifetimeBudgetMinor} {account.currency} minor units
            records a decision for 15 minutes. It doesn’t activate this campaign
            or start spending.
          </p>
          <output className="block">
            {latest && status === "approved"
              ? "Approved until " +
                new Date(latest.expiresAt).toLocaleString() +
                "."
              : status === "revoked"
                ? "Approval revoked."
                : status === "expired"
                  ? "Approval expired."
                  : "No approval recorded."}
          </output>
          {latest && status === "approved" ? (
            <Button
              className="min-h-11"
              disabled={disabled}
              onClick={() => decide("revoke")}
              variant="outline"
            >
              Revoke approval
            </Button>
          ) : (
            <Button
              className="min-h-11"
              disabled={disabled}
              onClick={() => decide("approve")}
            >
              Approve lifetime budget
            </Button>
          )}
          {!pending && (
            <MetaBudgetAudit
              campaign={key}
              client={client}
              disabled={busy}
              matchesCampaign={matchesCampaign}
              validDecision={validDecision}
              workspaceId={workspaceId}
            />
          )}
        </div>
      )}
    </div>
  );
}
