"use client";

import {
  type createMetaConsentClient,
  decodeMetaCampaignDraft,
  type MetaPreview,
  runEffect,
} from "@delulu/client";
import { Button } from "@delulu/design-system/components/ui/button";
import { Input } from "@delulu/design-system/components/ui/input";
import { Label } from "@delulu/design-system/components/ui/label";
import { type FormEvent, useState } from "react";
import type { SavedAccount } from "./linked-accounts";

import { deliveryMessage, MetaCampaignHistory } from "./meta-campaign-history";

type Draft = ReturnType<typeof decodeMetaCampaignDraft>;
const objectives = {
  OUTCOME_TRAFFIC: "Traffic",
  OUTCOME_AWARENESS: "Awareness",
  OUTCOME_ENGAGEMENT: "Engagement",
  OUTCOME_LEADS: "Leads",
  OUTCOME_SALES: "Sales",
  OUTCOME_APP_PROMOTION: "App promotion",
} satisfies Record<Draft["objective"], string>;
const categories = {
  NONE: "None apply",
  EMPLOYMENT: "Employment",
  HOUSING: "Housing",
  CREDIT: "Credit",
  ISSUES_ELECTIONS_POLITICS: "Social issues, elections or politics",
  ONLINE_GAMBLING_AND_GAMING: "Online gambling and gaming",
  FINANCIAL_PRODUCTS_SERVICES: "Financial products and services",
} satisfies Record<Draft["categories"][number], string>;
const separators = /[,\s]+/;

export function MetaCampaignForm({
  account,
  client,
  workspaceId,
}: {
  account: SavedAccount;
  client: ReturnType<typeof createMetaConsentClient>;
  workspaceId: string;
}) {
  const [review, setReview] = useState<MetaPreview>();
  const [sending, setSending] = useState(false);
  const [historyVersion, setHistoryVersion] = useState(0);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  function resetReview() {
    setReview(undefined);
    setMessage("");
  }
  async function createPaused() {
    if (!review || sending || busy) {
      return;
    }
    setSending(true);
    resetReview();
    try {
      const result = await runEffect(
        client.createPausedMetaCampaign({
          params: { workspaceId },
          payload: {
            action: "CREATE_PAUSED",
            accountId: account.id,
            grantId: account.grantId,
            revision: review.revision,
            draft: review.draft,
          },
        })
      );
      if (
        result.accountId !== account.id ||
        result.grantId !== account.grantId ||
        result.revision !== review.revision
      ) {
        throw new Error("Campaign mismatch");
      }
      setMessage(deliveryMessage(result));
    } catch {
      setMessage(
        "Couldn’t confirm creation. Check campaign history and Meta Ads Manager before trying again."
      );
    } finally {
      setSending(false);
      setHistoryVersion((value) => value + 1);
    }
  }
  async function preview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || sending) {
      return;
    }
    resetReview();
    const data = new FormData(event.currentTarget);
    let draft: Draft;
    try {
      draft = decodeMetaCampaignDraft({
        accountId: account.id,
        grantId: account.grantId,
        currency: account.currency,
        name: String(data.get("name")).trim(),
        objective: data.get("objective"),
        lifetimeBudgetMinor: data.get("budget"),
        categories: data.getAll("category").sort(),
        categoryCountries: String(data.get("countries"))
          .toUpperCase()
          .split(separators)
          .filter(Boolean)
          .sort(),
      });
    } catch {
      setMessage(
        "Check the campaign name and budget. Choose either None alone or special categories with unique two-letter country codes."
      );
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const result = await runEffect(
        client.previewMetaCampaign({ params: { workspaceId }, payload: draft })
      );
      if (
        result.timeZone !== account.timeZone ||
        !Object.entries(draft).every(
          ([key, value]) =>
            JSON.stringify(result.draft[key as keyof Draft]) ===
            JSON.stringify(value)
        )
      ) {
        setMessage(
          "The preview differs from your draft. Refresh your accounts and try again."
        );
        return;
      }
      setReview(result);
      setMessage(
        "Meta validated “" +
          draft.name +
          "” as a paused auction campaign with lowest-cost bidding. No campaign was created."
      );
    } catch {
      setMessage(
        "Meta validation failed. Check the draft and your account permissions."
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-3">
      <Button
        aria-expanded={open}
        className="min-h-11"
        disabled={busy || sending}
        onClick={() => {
          setOpen(!open);
          resetReview();
        }}
        variant="outline"
      >
        {open ? "Close campaign preview" : "Preview campaign"}
      </Button>
      {open && (
        <form onChange={resetReview} onSubmit={preview}>
          <fieldset className="grid gap-3 text-sm" disabled={busy || sending}>
            <legend>
              Validate a paused campaign for {account.name}. This sends the
              draft to Meta for validation only.
            </legend>
            <Label>
              Campaign name
              <Input maxLength={128} name="name" required />
            </Label>
            <label className="grid gap-1">
              Campaign objective
              <select
                className="min-h-11 rounded-md border bg-background px-3"
                name="objective"
              >
                {Object.entries(objectives).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <Label>
              Lifetime budget in {account.currency} minor units
              <Input
                inputMode="numeric"
                maxLength={19}
                name="budget"
                pattern="[1-9][0-9]*"
                required
              />
            </Label>
            <fieldset>
              <legend>Special ad categories</legend>
              {Object.entries(categories).map(([value, label]) => (
                <label className="flex min-h-11 items-center gap-2" key={value}>
                  <input name="category" type="checkbox" value={value} />
                  {label}
                </label>
              ))}
            </fieldset>
            <Label>
              Countries for special categories (leave blank for None)
              <Input name="countries" placeholder="US, CA" />
            </Label>
            <Button className="min-h-11" type="submit">
              {busy ? "Validating…" : "Validate with Meta"}
            </Button>
          </fieldset>
          <output>{sending ? "Submitting paused campaign…" : message}</output>
          {review && (
            <div className="space-y-2 break-words">
              <p>
                Create “{review.draft.name}” for {account.name} ({account.id})
                with a lifetime budget of {review.draft.lifetimeBudgetMinor}{" "}
                {account.currency} minor units? This will create a paused
                campaign in Meta. It does not authorize activation.
              </p>
              <Button className="min-h-11" onClick={createPaused} type="button">
                Create paused campaign
              </Button>
            </div>
          )}
        </form>
      )}
      {!sending && (
        <MetaCampaignHistory
          account={account}
          client={client}
          key={historyVersion}
          workspaceId={workspaceId}
        />
      )}
    </div>
  );
}
