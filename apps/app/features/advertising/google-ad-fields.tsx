"use client";
import { prepareGoogleAdGroup, type SearchDraft } from "@delulu/client";
import { Input } from "@delulu/design-system/components/ui/input";
import { Label } from "@delulu/design-system/components/ui/label";
import { Textarea } from "@delulu/design-system/components/ui/textarea";
import { useState } from "react";
import { formatBudget, parseBudget } from "./google-budget";

const matchTypes = ["EXACT", "PHRASE", "BROAD"] as const;

export function readAdGroup(read: (name: string) => string) {
  const lines = (name: string) =>
    read(name)
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
  return prepareGoogleAdGroup({
    name: read("groupName"),
    cpcBidMicros: parseBudget(read("bid")),
    finalUrl: read("destination"),
    keywords: matchTypes.flatMap((matchType) =>
      lines(matchType).map((text) => ({ text, matchType }))
    ),
    headlines: lines("headlines"),
    descriptions: lines("descriptions"),
  });
}

export function GoogleAdFields({ currency }: { currency: string }) {
  const [include, setInclude] = useState(false);
  return (
    <div className="space-y-3 sm:col-span-2">
      <label className="flex min-h-11 items-center gap-2">
        <input
          checked={include}
          name="includeAd"
          onChange={(event) => setInclude(event.target.checked)}
          type="checkbox"
        />{" "}
        Include a responsive Search ad
      </label>
      {include ? (
        <div className="grid min-w-0 gap-3 sm:grid-cols-2">
          <Label className="flex flex-col items-start gap-2">
            Ad group name
            <Input maxLength={255} name="groupName" required />
          </Label>
          <Label className="flex flex-col items-start gap-2">
            Maximum cost per click ({currency})
            <Input inputMode="decimal" name="bid" required />
          </Label>
          <Label className="flex flex-col items-start gap-2 sm:col-span-2">
            Landing page
            <Input
              name="destination"
              placeholder="https://example.com/offer"
              required
              type="url"
            />
          </Label>
          <p className="text-sm sm:col-span-2">
            Enter 1 to 100 keywords across the match types, one per line. Broad
            match can include related searches.
          </p>
          {matchTypes.map((type) => (
            <Label className="flex flex-col items-start gap-2" key={type}>
              {type[0] + type.slice(1).toLowerCase()} match keywords
              <Textarea name={type} rows={3} />
            </Label>
          ))}
          <p className="text-sm sm:col-span-2">
            Enter distinct lines. Google can combine them in different orders.
          </p>
          <Label className="flex flex-col items-start gap-2">
            Headlines (3–15, up to 30 characters each)
            <Textarea name="headlines" required rows={4} />
          </Label>
          <Label className="flex flex-col items-start gap-2">
            Descriptions (2–4, up to 90 characters each)
            <Textarea name="descriptions" required rows={4} />
          </Label>
        </div>
      ) : (
        <p className="text-muted-foreground text-sm">
          Without an ad, this campaign can only be created paused.
        </p>
      )}
    </div>
  );
}

export function GoogleAdSummary({ draft }: { draft: SearchDraft }) {
  const group = draft.adGroup;
  if (!group) {
    return (
      <span className="block">
        No ad included. Spend approval is unavailable.
      </span>
    );
  }
  return (
    <span className="block space-y-1 break-words">
      <strong>
        {group.name} · {draft.currency} {formatBudget(group.cpcBidMicros)} max
        CPC
      </strong>
      <span className="block break-all">{group.finalUrl}</span>
      {matchTypes.map((type) => {
        const words = group.keywords.filter((item) => item.matchType === type);
        return words.length ? (
          <span className="block" key={type}>
            {type} · {words.map((item) => item.text).join(" · ")}
          </span>
        ) : null;
      })}
      <span className="block">Headlines · {group.headlines.join(" · ")}</span>
      <span className="block">
        Descriptions · {group.descriptions.join(" · ")}
      </span>
    </span>
  );
}
