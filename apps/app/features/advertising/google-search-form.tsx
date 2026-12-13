"use client";
import {
  type createGoogleAdsClient,
  runEffect,
  type SearchDraft,
  type SearchPreview,
} from "@delulu/client";
import { Button } from "@delulu/design-system/components/ui/button";
import { Input } from "@delulu/design-system/components/ui/input";
import { Label } from "@delulu/design-system/components/ui/label";
import { type FormEvent, useState } from "react";
import { campaignMessage, GoogleSearchHistory } from "./google-search-history";
import type { SavedAccount } from "./linked-accounts";

const marker = /^DL-[a-f0-9]{32}-/;
const decimal = /^[0-9]{1,13}(?:\.[0-9]{1,6})?$/;
const id = /^[1-9][0-9]{0,18}$/;
const leadingZeros = /^0+/;
function targets(text: string) {
  const values = text
    .split(",")
    .map((value) => value.trim())
    .sort();
  if (
    values.length > 100 ||
    !values.every((value) => id.test(value)) ||
    new Set(values).size !== values.length
  ) {
    return;
  }
  return values;
}

function matches(
  preview: SearchPreview,
  draft: SearchDraft,
  account: SavedAccount
) {
  return (
    marker.test(preview.providerName) &&
    preview.providerName.slice(36) === draft.name &&
    preview.loginCustomerId === account.loginCustomerId &&
    preview.testAccount === account.testAccount &&
    preview.timeZone === account.timeZone &&
    Object.entries(draft).every(
      ([key, value]) =>
        JSON.stringify(preview.draft[key as keyof SearchDraft]) ===
        JSON.stringify(value)
    )
  );
}

export function GoogleSearchForm({
  client,
  workspaceId,
  account,
}: {
  client: ReturnType<typeof createGoogleAdsClient>;
  workspaceId: string;
  account: SavedAccount;
}) {
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<SearchPreview>();
  const [error, setError] = useState("");
  const [submission, setSubmission] = useState("");
  async function createPaused() {
    if (!preview || busy) {
      return;
    }
    const key = {
      customerId: account.id,
      grantId: account.grantId,
      revision: preview.revision,
    };
    setBusy(true);
    setPreview(undefined);
    setSubmission("Submitting paused campaign…");
    try {
      const state = await runEffect(
        client.createPausedSearch({
          params: { workspaceId },
          payload: { ...key, action: "CREATE_PAUSED" },
        })
      );
      if (
        state.customerId !== key.customerId ||
        state.grantId !== key.grantId ||
        state.revision !== key.revision
      ) {
        throw new Error("Unexpected receipt");
      }
      setSubmission(campaignMessage(state));
    } catch {
      setSubmission(
        "Couldn’t confirm creation. Review submitted campaigns before trying again."
      );
    } finally {
      setBusy(false);
    }
  }
  async function validate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) {
      return;
    }
    setError("");
    setSubmission("");
    setPreview(undefined);
    const data = new FormData(event.currentTarget);
    const read = (key: string) => String(data.get(key) ?? "").trim();
    const amount = read("budget");
    const [whole, fraction = ""] = amount.split(".");
    const totalBudgetMicros = (whole + fraction.padEnd(6, "0")).replace(
      leadingZeros,
      ""
    );
    if (
      !(decimal.test(amount) && totalBudgetMicros) ||
      BigInt(totalBudgetMicros) > 9223372036854775807n
    ) {
      setError("Enter a positive total with up to six decimal places.");
      return;
    }
    const locationIds = targets(read("locations"));
    const languageIds = targets(read("languages"));
    if (!(locationIds && languageIds)) {
      setError("Enter 1 to 100 distinct numeric IDs in each targeting field.");
      return;
    }
    const political = read("political");
    if (political !== "yes" && political !== "no") {
      setError("Choose whether this contains EU political advertising.");
      return;
    }
    const payload: SearchDraft = {
      customerId: account.id,
      grantId: account.grantId,
      currency: account.currency,
      name: read("campaign"),
      start: read("start"),
      end: read("end"),
      totalBudgetMicros,
      locationIds,
      languageIds,
      politicalAdvertising:
        political === "yes"
          ? "CONTAINS_EU_POLITICAL_ADVERTISING"
          : "DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING",
    };
    setBusy(true);
    try {
      const result = await runEffect(
        client.previewSearch({ params: { workspaceId }, payload })
      );
      if (!matches(result, payload, account)) {
        throw new Error("Campaign preview mismatch");
      }
      setPreview(result);
    } catch {
      setError(
        "Couldn’t verify this draft. Check the account, dates, budget and targeting, then try again."
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="rounded-lg border p-3">
      <summary className="min-h-11 cursor-pointer py-2 font-medium">
        Preview a Search campaign
      </summary>
      <p className="text-muted-foreground text-sm">
        Choose 3 to 90 days starting after today in {account.timeZone}.
        Validation alone creates nothing. Creating a paused campaign requires a
        separate confirmation.
      </p>
      <form
        className="mt-3 space-y-3"
        onChange={() => {
          setPreview(undefined);
          setError("");
        }}
        onSubmit={validate}
      >
        <fieldset className="grid min-w-0 gap-3 sm:grid-cols-2" disabled={busy}>
          <Label className="flex flex-col items-start gap-2">
            Campaign name
            <Input maxLength={128} name="campaign" required />
          </Label>
          <Label className="flex flex-col items-start gap-2">
            Total budget ({account.currency})
            <Input
              inputMode="decimal"
              name="budget"
              placeholder="120.00"
              required
            />
          </Label>
          <Label className="flex flex-col items-start gap-2">
            Start date
            <Input name="start" required type="date" />
          </Label>
          <Label className="flex flex-col items-start gap-2">
            End date
            <Input name="end" required type="date" />
          </Label>
          <Label className="flex flex-col items-start gap-2">
            Location IDs
            <Input name="locations" placeholder="2840, 2124" required />
          </Label>
          <Label className="flex flex-col items-start gap-2">
            Language IDs
            <Input name="languages" placeholder="1000" required />
          </Label>
          <fieldset className="sm:col-span-2">
            <legend>Does this contain EU political advertising?</legend>
            <div className="flex gap-4">
              {["Yes", "No"].map((label) => (
                <label className="flex min-h-11 items-center gap-2" key={label}>
                  <input
                    name="political"
                    required
                    type="radio"
                    value={label.toLowerCase()}
                  />
                  {label}
                </label>
              ))}
            </div>
          </fieldset>
          <Button className="min-h-11" type="submit">
            {busy ? "Please wait…" : "Validate draft"}
          </Button>
        </fieldset>
        {error && <p role="alert">{error}</p>}
        {preview && (
          <output className="block space-y-1 break-words rounded-md bg-muted p-3">
            <strong>Validated paused draft</strong>
            <span className="block">{preview.providerName}</span>
            <span className="block">
              Customer {preview.draft.customerId} · {preview.draft.currency}{" "}
              {formatBudget(preview.draft.totalBudgetMicros)} total
            </span>
            <span className="block">
              {preview.draft.start} to {preview.draft.end} · {preview.timeZone}
            </span>
            <span className="block">
              Google Search only · Manual CPC · Presence targeting
            </span>
            <span className="block">
              Locations {preview.draft.locationIds.join(", ")} · Languages{" "}
              {preview.draft.languageIds.join(", ")}
            </span>
            <span className="block">
              {preview.draft.politicalAdvertising ===
              "CONTAINS_EU_POLITICAL_ADVERTISING"
                ? "Contains EU political advertising"
                : "Does not contain EU political advertising"}
            </span>
          </output>
        )}
      </form>
      {preview && (
        <Button
          className="mt-3 min-h-11"
          disabled={busy}
          onClick={createPaused}
          type="button"
        >
          Create paused campaign
        </Button>
      )}
      {submission && <output className="mt-2 block">{submission}</output>}
      <GoogleSearchHistory
        account={account}
        client={client}
        key={submission}
        workspaceId={workspaceId}
      />
    </details>
  );
}
function formatBudget(micros: string) {
  const value = micros.padStart(7, "0");
  return value.slice(0, -6) + "." + value.slice(-6);
}
