"use client";
import {
  type GoogleAdInventory,
  type GoogleAdMetrics,
  type MetaAdReport,
  type MetaAdSetInventory,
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
import type { AdConnection, SavedAccount } from "./linked-accounts";

const labels = {
  account: "Account",
  campaign: "Campaign",
  adset: "Ad set",
  adSets: "Ad set settings",
  adGroup: "Ad group",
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

function AdSetSettings({ inventory }: { inventory: MetaAdSetInventory }) {
  return (
    <>
      <p className="text-muted-foreground text-sm">
        Budgets in {inventory.currency} minor units · Retrieved{" "}
        {new Date(inventory.fetchedAt).toLocaleString()}
      </p>
      {!inventory.adSets.length && <p>Meta returned no ad sets.</p>}
      {inventory.adSets.map((item) => (
        <article className="space-y-2 border-t pt-3" key={item.id}>
          <h3 className="break-words font-medium">
            {item.name || "Ad set"} · {item.id}
          </h3>
          <p className="text-sm">Campaign {item.campaignId}</p>
          <dl className="grid grid-cols-2 gap-3 text-sm">
            {[
              ["Configured status", item.status],
              ["Effective status", item.effectiveStatus],
              ["Daily budget", item.dailyBudgetMinor],
              ["Lifetime budget", item.lifetimeBudgetMinor],
              ["Optimization goal", item.optimizationGoal],
              ["Billing event", item.billingEvent],
              ["Included countries", item.countries?.join(", ")],
              ["Publisher platforms", item.publisherPlatforms?.join(", ")],
            ].map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd className="break-words font-medium tabular-nums">
                  {value || "Unavailable"}
                </dd>
              </div>
            ))}
          </dl>
        </article>
      ))}
    </>
  );
}

export function AdvertisingReport({
  account,
  connection,
  workspaceId,
}: {
  account: SavedAccount;
  connection: AdConnection;
  workspaceId: string;
}) {
  const [range, setRange] = useState(() => lastWeek(account.timeZone));
  const [level, setLevel] = useState<keyof typeof labels>("account");
  const [result, setResult] = useState<
    | MetaAdSetInventory
    | MetaAdReport
    | MetaCreativeLibrary
    | GoogleAdMetrics
    | GoogleAdInventory
  >();
  const [offset, setOffset] = useState(0);
  const page = result && "rows" in result ? result : undefined;
  const sets = result && "adSets" in result ? result : undefined;
  const library =
    result && ("creatives" in result || "assets" in result)
      ? result
      : undefined;
  const creatives =
    library && ("assets" in library ? library.assets : library.creatives);
  const currency =
    page && ("account" in page ? page.account.currency : page.currency);
  const total = page?.rows.length ?? creatives?.length ?? 0;
  const pageSize = 25;
  const excluded =
    connection.provider === "Meta" ? ["adGroup"] : ["adset", "adSets"];
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const valid =
    level === "adSets" ||
    level === "creatives" ||
    (range.since && range.until && range.since <= range.until);
  function clear() {
    setResult(undefined);
    setOffset(0);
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
      const selection = {
        grantId: account.grantId,
        ...(cursor ? { cursor } : {}),
      };
      if (connection.provider === "Meta" && level !== "adGroup") {
        const payload = { ...selection, accountId: account.id };
        if (level === "adSets") {
          const inventory = await runEffect(
            connection.client.adSets({ params, payload })
          );
          if (
            inventory.accountId !== account.id ||
            inventory.currency !== account.currency
          ) {
            setFailed(true);
            return;
          }
          setResult(inventory);
          return;
        }
        setResult(
          level === "creatives"
            ? await runEffect(connection.client.creatives({ params, payload }))
            : await runEffect(
                connection.client.report({
                  params,
                  payload: { ...payload, level, ...range },
                })
              )
        );
      } else if (
        connection.provider === "Google Ads" &&
        level !== "adset" &&
        level !== "adSets"
      ) {
        const payload = { ...selection, customerId: account.id };
        setResult(
          level === "creatives"
            ? await runEffect(connection.client.assets({ params, payload }))
            : await runEffect(
                connection.client.report({
                  params,
                  payload: { ...payload, level, ...range },
                })
              )
        );
      }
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
          if (!excluded.includes(value) && Object.hasOwn(labels, value)) {
            clear();
            setLevel(value as keyof typeof labels);
          }
        }}
        value={level}
      >
        <SelectTrigger aria-label="Report level" className="min-h-11 w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {Object.entries(labels)
            .filter(([key]) => !excluded.includes(key))
            .map(([key, label]) => (
              <SelectItem key={key} value={key}>
                {label}
              </SelectItem>
            ))}
        </SelectContent>
      </Select>
      {level === "adSets" ? (
        <p className="text-muted-foreground text-sm">
          Current delivery settings. Countries and platforms show only part of
          the targeting rules.
        </p>
      ) : level === "creatives" ? (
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
          : level === "adSets"
            ? "Load ad sets"
            : level === "creatives"
              ? "Load creatives"
              : "Run report"}
      </Button>
      {failed && (
        <p role="alert">
          Couldn’t load the report. Refresh the account list and try again.
        </p>
      )}
      {sets && <AdSetSettings inventory={sets} />}
      {page && (
        <>
          <p className="text-muted-foreground text-sm">
            {labels[page.level]} · {currency} · Retrieved{" "}
            {new Date(page.fetchedAt).toLocaleString()}
          </p>
          {!page.rows.length && (
            <p>{connection.provider} returned no rows for these dates.</p>
          )}
          {page.rows.slice(offset, offset + pageSize).map((row) => {
            const id =
              "id" in row
                ? row.id
                : (row.adId ?? row.adGroupId ?? row.campaignId ?? account.id);
            const name =
              "name" in row
                ? row.name
                : row.adId
                  ? row.adName
                  : row.adGroupId
                    ? row.adGroupName
                    : row.campaignId
                      ? row.campaignName
                      : account.name;
            return (
              <article
                className="space-y-2 border-t pt-3"
                key={"adGroupId" in row ? row.adGroupId + "/" + id : id}
              >
                <h3 className="break-words font-medium">
                  {name || labels[page.level]} · {id}
                </h3>
                <dl className="grid grid-cols-2 gap-3 text-sm">
                  <div>
                    <dt>Spend</dt>
                    <dd className="break-all font-medium tabular-nums">
                      {row.spend === null
                        ? "Unavailable"
                        : currency + " " + row.spend}
                    </dd>
                  </div>
                  <div>
                    {"attributionSetting" in row ? (
                      <>
                        <dt>Attribution</dt>
                        <dd className="break-words">
                          {row.attributionSetting ?? "Unavailable"}
                        </dd>
                      </>
                    ) : (
                      <>
                        <dt>{row.adType ? "Ad type" : "Access"}</dt>
                        <dd className="break-words">
                          {row.adType ?? account.route}
                        </dd>
                      </>
                    )}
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
            );
          })}
        </>
      )}
      {library && creatives && (
        <>
          <p className="text-muted-foreground text-sm">
            Retrieved {new Date(library.fetchedAt).toLocaleString()}
          </p>
          {!creatives.length && (
            <p>{connection.provider} returned no creatives.</p>
          )}
          {creatives.slice(offset, offset + pageSize).map((item) => (
            <article className="space-y-1 border-t pt-3" key={item.id}>
              <h3 className="break-words font-medium">
                {item.name || "Creative"} · {item.id}
              </h3>
              <p className="text-sm">
                {"type" in item
                  ? item.type
                  : (item.objectType ?? "Type unavailable") +
                    " · " +
                    (item.status ?? "Status unavailable")}
              </p>
            </article>
          ))}
        </>
      )}
      {offset > 0 && (
        <Button
          className="min-h-11"
          onClick={() => setOffset(offset - pageSize)}
          variant="outline"
        >
          Previous results
        </Button>
      )}
      {offset + pageSize < total ? (
        <Button
          className="min-h-11"
          onClick={() => setOffset(offset + pageSize)}
          variant="outline"
        >
          Next results
        </Button>
      ) : (
        result?.nextCursor && (
          <Button
            className="min-h-11"
            onClick={() => load(result.nextCursor ?? undefined)}
            variant="outline"
          >
            Next results
          </Button>
        )
      )}
    </section>
  );
}
