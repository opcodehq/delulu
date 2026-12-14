"use client";
import {
  type createGoogleAdsClient,
  runEffect,
  type SearchState,
  type SpendReview,
} from "@delulu/client";
import { Button } from "@delulu/design-system/components/ui/button";
import { useState } from "react";
import {
  approvalStatus,
  useApprovalStatus,
  validApproval,
} from "./approval-status";
import { GoogleAdSummary } from "./google-ad-fields";
import { formatBudget, sameCampaign } from "./google-budget";
import type { SavedAccount } from "./linked-accounts";

type Created = Extract<SearchState, { campaignId: string }>;
type Terms = NonNullable<SpendReview["latest"]>;
function matchesTerms(review: SpendReview, approval: Terms) {
  return (
    sameCampaign(review, approval) &&
    validApproval(approval) &&
    approval.currency === review.draft.currency &&
    approval.totalBudgetMicros === review.draft.totalBudgetMicros
  );
}

export function GoogleSearchControls({
  client,
  workspaceId,
  account,
  state,
  name,
  busy,
  change,
}: {
  client: ReturnType<typeof createGoogleAdsClient>;
  workspaceId: string;
  account: SavedAccount;
  state: Created;
  name: string;
  busy: boolean;
  change: (run: () => Promise<SearchState>) => Promise<void>;
}) {
  const [review, setReview] = useState<SpendReview>();
  const status = useApprovalStatus(review?.latest);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const params = { workspaceId };
  const key = {
    customerId: account.id,
    grantId: account.grantId,
    revision: state.revision,
  };
  const campaign = { ...key, campaignId: state.campaignId };
  const terms = { ...campaign, budgetId: state.budgetId };
  const disabled = busy || pending;
  if (state.phase === "activating" || state.phase === "pausing") {
    return null;
  }
  if (state.phase !== "paused") {
    return (
      <div className="flex flex-wrap gap-2">
        {"changeId" in state && (
          <Button
            className="min-h-11"
            disabled={disabled}
            onClick={() =>
              change(() =>
                runEffect(
                  client.reconcileGoogleChange({
                    params,
                    payload: { ...campaign, changeId: state.changeId },
                  })
                )
              )
            }
            variant="outline"
          >
            Check status at Google
          </Button>
        )}
        <Button
          className="min-h-11"
          disabled={disabled}
          onClick={() =>
            change(() =>
              runEffect(
                client.pauseGoogleSearch({
                  params,
                  payload: {
                    ...campaign,
                    changeId: crypto.randomUUID(),
                    action: "PAUSE",
                  },
                })
              )
            )
          }
        >
          Pause campaign
        </Button>
      </div>
    );
  }
  async function decide(action: "review" | "approve" | "revoke") {
    if (disabled) {
      return;
    }
    setError("");
    setPending(true);
    try {
      if (action === "review") {
        const result = await runEffect(
          client.reviewGoogleSpend({ params, payload: key })
        );
        const { draft } = result;
        if (
          !sameCampaign(terms, result) ||
          result.loginCustomerId !== account.loginCustomerId ||
          result.timeZone !== account.timeZone ||
          result.testAccount !== account.testAccount ||
          draft.grantId !== key.grantId ||
          draft.customerId !== key.customerId ||
          draft.name !== name ||
          draft.currency !== account.currency ||
          (result.latest && !matchesTerms(result, result.latest))
        ) {
          throw new Error("Campaign mismatch");
        }
        setReview(result);
      } else if (review) {
        const approvalId =
          action === "approve"
            ? crypto.randomUUID()
            : review.latest?.approvalId;
        if (!approvalId) {
          throw new Error("Missing approval");
        }
        const latest =
          action === "approve"
            ? await runEffect(
                client.approveGoogleSpend({
                  params,
                  payload: {
                    ...terms,
                    approvalId,
                    currency: review.draft.currency,
                    totalBudgetMicros: review.draft.totalBudgetMicros,
                    action: "APPROVE_SPEND",
                  },
                })
              )
            : await runEffect(
                client.revokeGoogleSpend({
                  params,
                  payload: { ...key, approvalId, action: "REVOKE_SPEND" },
                })
              );
        if (
          latest.approvalId !== approvalId ||
          !matchesTerms(review, latest) ||
          (action === "revoke" && latest.status === "approved")
        ) {
          throw new Error("Decision mismatch");
        }
        setReview({ ...review, latest });
      }
    } catch {
      setReview(undefined);
      setError(
        "Couldn’t verify this decision. Review spend again before continuing."
      );
    } finally {
      setPending(false);
    }
  }
  const approval = review?.latest;
  return (
    <div className="space-y-2">
      <Button
        className="min-h-11"
        disabled={disabled}
        onClick={() => decide("review")}
        variant="outline"
      >
        {review ? "Refresh spend review" : "Review spend"}
      </Button>
      {error && <p role="alert">{error}</p>}
      {review && (
        <div className="space-y-2 rounded-md border p-3">
          <p className="break-all">{review.providerName}</p>
          <p>
            Customer {account.id} · Campaign {state.campaignId} · Budget{" "}
            {state.budgetId}
          </p>
          <p className="font-medium">
            {review.draft.currency}{" "}
            {formatBudget(review.draft.totalBudgetMicros)} total
          </p>
          <p>
            {review.draft.start} to {review.draft.end} · {review.timeZone}
          </p>
          <p>
            Locations {review.draft.locationIds.join(", ")} · Languages{" "}
            {review.draft.languageIds.join(", ")}
          </p>
          <p>
            {review.draft.politicalAdvertising ===
            "CONTAINS_EU_POLITICAL_ADVERTISING"
              ? "Contains EU political advertising"
              : "Does not contain EU political advertising"}
          </p>
          <GoogleAdSummary draft={review.draft} />
          {review.draft.adGroup ? (
            approval && status === "approved" ? (
              <>
                <p>
                  Approved until {new Date(approval.expiresAt).toLocaleString()}
                  . Activation allows this campaign to spend the approved total.
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    className="min-h-11"
                    disabled={disabled}
                    onClick={() => {
                      if (approvalStatus(approval) !== "approved") {
                        setReview(undefined);
                        setError(
                          "Approval expired. Review spend again before continuing."
                        );
                        return;
                      }
                      return change(() =>
                        runEffect(
                          client.activateGoogleSearch({
                            params,
                            payload: {
                              ...terms,
                              currency: approval.currency,
                              totalBudgetMicros: approval.totalBudgetMicros,
                              approvalId: approval.approvalId,
                              action: "ACTIVATE",
                            },
                          })
                        )
                      );
                    }}
                  >
                    Activate campaign
                  </Button>
                  <Button
                    className="min-h-11"
                    disabled={disabled}
                    onClick={() => decide("revoke")}
                    variant="outline"
                  >
                    Revoke approval
                  </Button>
                </div>
              </>
            ) : (
              <>
                {approval && <p>Previous approval {status}.</p>}
                <p>
                  Approval lasts 15 minutes. The campaign stays paused until you
                  activate it.
                </p>
                <Button
                  className="min-h-11"
                  disabled={disabled}
                  onClick={() => decide("approve")}
                >
                  Approve total spend
                </Button>
              </>
            )
          ) : null}
        </div>
      )}
    </div>
  );
}
