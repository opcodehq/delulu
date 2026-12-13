"use client";
import {
  type createMetaConsentClient,
  type LinkedMetaPage,
  type MetaAdReport,
  type MetaCreativeLibrary,
  runEffect,
} from "@delulu/client";
import { Button } from "@delulu/design-system/components/ui/button";
import { Input } from "@delulu/design-system/components/ui/input";
import { Label } from "@delulu/design-system/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@delulu/design-system/components/ui/select";
import { useState } from "react";

const levels = {
  account: "Account",
  campaign: "Campaign",
  adset: "Ad set",
  ad: "Ad",
  creatives: "Creative library",
} as const;
function lastWeek(timeZone: string) {
  try {
    const local = new Intl.DateTimeFormat("sv-SE", { timeZone }).format(
      new Date()
    );
    const day = (offset: number) =>
      new Date(Date.parse(local) - offset * 86_400_000)
        .toISOString()
        .slice(0, 10);
    return { since: day(7), until: day(1) };
  } catch {
    return { since: "", until: "" };
  }
}

export function MetaReport({
  account,
  client,
  workspaceId,
}: {
  account: LinkedMetaPage["accounts"][number];
  client: ReturnType<typeof createMetaConsentClient>;
  workspaceId: string;
}) {
  const [range, setRange] = useState(() => lastWeek(account.timeZone));
  const [level, setLevel] = useState<keyof typeof levels>("account");
  const [result, setResult] = useState<MetaAdReport | MetaCreativeLibrary>();
  const page = result && "rows" in result ? result : undefined;
  const library = result && "creatives" in result ? result : undefined;
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const valid =
    level === "creatives" ||
    (range.since && range.until && range.since <= range.until);
  function clear() {
    setResult(undefined);
    setFailed(false);
  }
  async function load(cursor?: string) {
    if (!valid || busy) {
      return;
    }
    setBusy(true);
    clear();
    try {
      const params = { workspaceId };
      const payload = {
        accountId: account.id,
        grantId: account.grantId,
        ...(cursor ? { cursor } : {}),
      };
      setResult(
        level === "creatives"
          ? await runEffect(client.creatives({ params, payload }))
          : await runEffect(
              client.report({
                params,
                payload: { ...payload, level, ...range },
              })
            )
      );
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section
      aria-label={"Reporting for " + account.name}
      className="space-y-3 rounded-lg border p-3"
    >
      <Select
        disabled={busy}
        onValueChange={(value) => {
          if (Object.hasOwn(levels, value)) {
            clear();
            setLevel(value as keyof typeof levels);
          }
        }}
        value={level}
      >
        <SelectTrigger aria-label="Report level" className="min-h-11 w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {Object.entries(levels).map(([key, label]) => (
            <SelectItem key={key} value={key}>
              {label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {level === "creatives" ? (
        <p className="text-muted-foreground text-sm">
          Current creative inventory for this ad account.
        </p>
      ) : (
        <>
          {" "}
          <div className="grid gap-3 sm:grid-cols-2">
            {(["since", "until"] as const).map((key) => (
              <div className="space-y-2" key={key}>
                <Label htmlFor={account.id + "-" + key}>
                  {key === "since" ? "Start date" : "End date"}
                </Label>
                <Input
                  className="min-h-11"
                  disabled={busy}
                  id={account.id + "-" + key}
                  onChange={(event) => {
                    clear();
                    setRange({ ...range, [key]: event.currentTarget.value });
                  }}
                  type="date"
                  value={range[key]}
                />
              </div>
            ))}
          </div>
          <p className="text-muted-foreground text-sm">
            Both dates included · {account.timeZone}
          </p>
        </>
      )}
      {!valid && (
        <p role="alert">Select a start date on or before the end date.</p>
      )}
      <Button
        className="min-h-11"
        disabled={!valid || busy}
        onClick={() => load()}
      >
        {busy
          ? "Loading…"
          : level === "creatives"
            ? "Load creatives"
            : "Run report"}
      </Button>
      {failed && (
        <p role="alert">
          Couldn’t load the report. Check the dates and refresh the account
          list.
        </p>
      )}
      {page && (
        <>
          <p className="text-muted-foreground text-sm">
            {levels[page.level]} · {page.currency} · Retrieved{" "}
            {new Date(page.fetchedAt).toLocaleString()}
          </p>
          {!page.rows.length && <p>Meta returned no rows for these dates.</p>}
          {page.rows.map((row) => (
            <article className="space-y-2 border-t pt-3" key={row.id}>
              <h3 className="break-words font-medium">
                {row.name || levels[page.level]} · {row.id}
              </h3>
              <dl className="grid grid-cols-2 gap-3 text-sm">
                <div>
                  <dt>Spend</dt>
                  <dd className="break-all font-medium tabular-nums">
                    {row.spend === null
                      ? "Unavailable"
                      : page.currency + " " + row.spend}
                  </dd>
                </div>
                <div>
                  <dt>Attribution</dt>
                  <dd className="break-words">
                    {row.attributionSetting ?? "Unavailable"}
                  </dd>
                </div>
                <div>
                  <dt>Impressions</dt>
                  <dd>{row.impressions ?? "Unavailable"}</dd>
                </div>
                <div>
                  <dt>Clicks</dt>
                  <dd>{row.clicks ?? "Unavailable"}</dd>
                </div>
              </dl>
            </article>
          ))}
        </>
      )}
      {library && (
        <>
          <p className="text-muted-foreground text-sm">
            Retrieved {new Date(library.fetchedAt).toLocaleString()}
          </p>
          {!library.creatives.length && <p>Meta returned no creatives.</p>}
          {library.creatives.map((item) => (
            <article className="space-y-1 border-t pt-3" key={item.id}>
              <h3 className="break-words font-medium">
                {item.name || "Creative"} · {item.id}
              </h3>
              <p className="text-sm">
                {item.objectType ?? "Type unavailable"} ·{" "}
                {item.status ?? "Status unavailable"}
              </p>
            </article>
          ))}
        </>
      )}
      {result?.nextCursor && (
        <Button
          className="min-h-11"
          onClick={() => load(result.nextCursor ?? undefined)}
          variant="outline"
        >
          Next results
        </Button>
      )}
    </section>
  );
}
