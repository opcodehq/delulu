"use client";
import {
  advertisingCsv,
  type GoogleAdInventory,
  type GoogleAdMetrics,
  type GoogleCampaignInventory,
  type GoogleConversionInventory,
  type GoogleDeliveryInventory,
  type MetaAdInventory,
  type MetaAdReport,
  type MetaAdSetInventory,
  type MetaCampaignInventory,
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
import { useRef, useState } from "react";
import { downloadCsv } from "@/shared/download-csv";
import { FullReportDownload } from "./full-report-download";
import { GoogleInventory } from "./google-inventory";
import type { AdConnection, SavedAccount } from "./linked-accounts";
import {
  createReportHistory,
  reportRowKey,
  type SpendSummary,
} from "./report-history";

const labels = {
  conversionActions: "Conversion actions",
  account: "Account",
  campaign: "Campaign",
  campaigns: "Campaign settings",
  adset: "Ad set",
  adSets: "Ad set settings",
  adGroup: "Ad group",
  adGroups: "Ad group settings",
  ad: "Ad",
  ads: "Ad settings",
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

const inventoryLabels = {
  conversionActions: {
    button: "Load conversion actions",
    description:
      "Check which account owns each conversion action and how Google attributes conversions.",
  },
  adGroups: {
    button: "Load ad groups",
    description:
      "Current group bids and campaign status. A bid can differ from the price paid per click.",
  },
  campaigns: {
    button: "Load campaigns",
    description:
      "Current campaign objectives, delivery status and budgets. Individual ad sets may have their own budgets.",
  },
  ads: {
    button: "Load ads",
    description:
      "Current ad settings and the status of the parent ad group or ad set.",
  },
  adSets: {
    button: "Load ad sets",
    description:
      "Current delivery settings. Countries and platforms show only part of the targeting rules.",
  },
  creatives: {
    button: "Load creatives",
    description: "Current creative inventory for this ad account.",
  },
};

function AdSettings({ inventory }: { inventory: MetaAdInventory }) {
  return (
    <>
      <p className="text-muted-foreground text-sm">
        Retrieved {new Date(inventory.fetchedAt).toLocaleString()}
      </p>
      {!inventory.ads.length && <p>Meta returned no ads.</p>}
      {inventory.ads.map((ad) => (
        <article className="space-y-2 border-t pt-3" key={ad.id}>
          <h3 className="break-words font-medium">
            {ad.name || "Ad"} · {ad.id}
          </h3>
          <p className="break-words text-sm">
            Campaign {ad.campaignId} · Ad set {ad.adSetId}
          </p>
          <dl className="grid grid-cols-2 gap-3 text-sm">
            <div>
              <dt>Configured status</dt>
              <dd className="break-words font-medium">{ad.status}</dd>
            </div>
            <div>
              <dt>Effective status</dt>
              <dd className="break-words font-medium">{ad.effectiveStatus}</dd>
            </div>
            <div className="col-span-2">
              <dt>Creative</dt>
              {ad.creative ? (
                <dd className="break-words">
                  <p className="font-medium">
                    {ad.creative.name || "Creative"} · {ad.creative.id}
                  </p>
                  <p>
                    {ad.creative.objectType ?? "Type unavailable"} ·{" "}
                    {ad.creative.status ?? "Status unavailable"}
                  </p>
                </dd>
              ) : (
                <dd>Creative unavailable</dd>
              )}
            </div>
          </dl>
        </article>
      ))}
    </>
  );
}

function DeliverySettings({
  inventory,
}: {
  inventory: MetaAdSetInventory | MetaCampaignInventory;
}) {
  const items =
    "campaigns" in inventory ? inventory.campaigns : inventory.adSets;
  const label = "campaigns" in inventory ? "Campaign" : "Ad set";
  return (
    <>
      <p className="text-muted-foreground text-sm">
        Budgets in {inventory.currency} minor units · Retrieved{" "}
        {new Date(inventory.fetchedAt).toLocaleString()}
      </p>
      {!items.length && <p>Meta returned no {label.toLowerCase()}s.</p>}
      {items.map((item) => (
        <article className="space-y-2 border-t pt-3" key={item.id}>
          <h3 className="break-words font-medium">
            {item.name || label} · {item.id}
          </h3>
          {"campaignId" in item && (
            <p className="text-sm">Campaign {item.campaignId}</p>
          )}
          <dl className="grid grid-cols-2 gap-3 text-sm">
            {[
              ["Configured status", item.status],
              ["Effective status", item.effectiveStatus],
              ["Daily budget", item.dailyBudgetMinor],
              ["Lifetime budget", item.lifetimeBudgetMinor],
              ...("objective" in item
                ? [
                    ["Objective", item.objective],
                    ["Buying type", item.buyingType],
                    ["Bid strategy", item.bidStrategy],
                  ]
                : [
                    ["Optimization goal", item.optimizationGoal],
                    ["Billing event", item.billingEvent],
                    ["Included countries", item.countries?.join(", ")],
                    [
                      "Publisher platforms",
                      item.publisherPlatforms?.join(", "),
                    ],
                  ]),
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
  const [daily, setDaily] = useState(false);
  const breakdown = daily ? "day" : undefined;
  const [level, setLevel] = useState<keyof typeof labels>("account");
  const [result, setResult] = useState<
    | MetaAdInventory
    | MetaCampaignInventory
    | MetaAdSetInventory
    | MetaAdReport
    | MetaCreativeLibrary
    | GoogleAdMetrics
    | GoogleCampaignInventory
    | GoogleConversionInventory
    | GoogleDeliveryInventory
    | GoogleAdInventory
  >();
  const [offset, setOffset] = useState(0);
  const page = result && "rows" in result ? result : undefined;
  const filename =
    page &&
    [
      "account" in page ? "google-ads" : "meta",
      account.id,
      page.level,
      ...(page.breakdown ? [page.breakdown] : []),
      page.since,
      page.until,
    ].join("-");
  const googleSettings =
    result &&
    ("campaigns" in result ||
      "items" in result ||
      "conversionActions" in result) &&
    "account" in result
      ? result
      : undefined;
  const settings =
    result &&
    !("account" in result) &&
    ("adSets" in result || "campaigns" in result)
      ? result
      : undefined;
  const library =
    result && ("creatives" in result || "assets" in result)
      ? result
      : undefined;
  const creatives =
    library && ("assets" in library ? library.assets : library.creatives);
  const currency =
    page && ("account" in page ? page.account.currency : page.currency);
  const total =
    page?.rows.length ??
    creatives?.length ??
    (
      googleSettings &&
      ("conversionActions" in googleSettings
        ? googleSettings.conversionActions
        : "campaigns" in googleSettings
          ? googleSettings.campaigns
          : googleSettings.items)
    )?.length ??
    0;
  const pageSize = 25;
  const excluded =
    connection.provider === "Meta"
      ? ["adGroup", "adGroups", "conversionActions"]
      : ["adset", "adSets"];
  const [busy, setBusy] = useState(false);
  const [summary, setSummary] = useState<SpendSummary>();
  const history = useRef<ReturnType<typeof createReportHistory> | null>(null);
  const [failure, setFailure] = useState<{
    repeated?: boolean;
    cursor?: string;
  }>();
  const inventoryLabel =
    level === "conversionActions" ||
    level === "campaigns" ||
    level === "adGroups" ||
    level === "ads" ||
    level === "adSets" ||
    level === "creatives"
      ? inventoryLabels[level]
      : undefined;
  const valid =
    !!inventoryLabel ||
    (range.since && range.until && range.since <= range.until);
  function clear(continuing = false) {
    if (!continuing) {
      history.current = null;
    }
    setSummary(undefined);
    setResult(undefined);
    setOffset(0);
    setFailure(undefined);
  }
  function matchesRange(data: GoogleAdMetrics | MetaAdReport) {
    return (
      Number.isFinite(new Date(data.fetchedAt).getTime()) &&
      data.level === level &&
      data.breakdown === breakdown &&
      data.rows.every(({ date }) =>
        daily
          ? date !== undefined && date >= range.since && date <= range.until
          : date === undefined
      ) &&
      data.since === range.since &&
      data.until === range.until
    );
  }
  async function read(cursor?: string, signal?: AbortSignal) {
    const params = { workspaceId };
    const period = breakdown ? ({ ...range, breakdown } as const) : range;
    const selection = {
      grantId: account.grantId,
      ...(cursor ? { cursor } : {}),
    };
    if (
      connection.provider === "Meta" &&
      level !== "conversionActions" &&
      level !== "adGroup" &&
      level !== "adGroups"
    ) {
      const payload = { ...selection, accountId: account.id };
      const request = { params, payload };
      const data =
        level === "campaigns"
          ? await runEffect(connection.client.campaigns(request))
          : level === "ads"
            ? await runEffect(connection.client.ads(request))
            : level === "adSets"
              ? await runEffect(connection.client.adSets(request))
              : level === "creatives"
                ? await runEffect(connection.client.creatives(request))
                : await runEffect(
                    connection.client.report({
                      params,
                      payload: { ...payload, level, ...period },
                    }),
                    signal
                  );
      if (
        data.accountId !== account.id ||
        ("currency" in data && data.currency !== account.currency) ||
        ("rows" in data &&
          (data.timeZone !== account.timeZone || !matchesRange(data)))
      ) {
        throw new Error("Report does not match the selected account or dates.");
      }
      return data;
    }
    if (
      connection.provider === "Google Ads" &&
      level !== "adset" &&
      level !== "adSets"
    ) {
      const payload = { ...selection, customerId: account.id };
      const data =
        level === "ads" || level === "adGroups"
          ? await runEffect(
              connection.client.deliverySettings({
                params,
                payload: { ...payload, kind: level },
              })
            )
          : level === "conversionActions"
            ? await runEffect(
                connection.client.conversionActions({ params, payload })
              )
            : level === "campaigns"
              ? await runEffect(
                  connection.client.campaigns({ params, payload })
                )
              : level === "creatives"
                ? await runEffect(connection.client.assets({ params, payload }))
                : await runEffect(
                    connection.client.report({
                      params,
                      payload: { ...payload, level, ...period },
                    }),
                    signal
                  );
      const current = data.account;
      if (
        current.customerId !== account.id ||
        current.loginCustomerId !== account.loginCustomerId ||
        current.currency !== account.currency ||
        current.timeZone !== account.timeZone ||
        current.testAccount !== account.testAccount ||
        ("items" in data && data.kind !== level) ||
        current.manager ||
        current.status !== "ENABLED" ||
        ("rows" in data && !matchesRange(data))
      ) {
        throw new Error("Report does not match the selected account or dates.");
      }
      return data;
    }
    throw new Error("Unsupported report level.");
  }
  async function load(cursor?: string) {
    if (!valid || busy) {
      return;
    }
    setBusy(true);
    clear(!!cursor);
    function show(data: NonNullable<typeof result>) {
      if ("rows" in data) {
        history.current ??= createReportHistory();
        const accepted = history.current(data);
        if (!accepted) {
          setFailure({ repeated: true, cursor });
          return;
        }
        setSummary(accepted);
      }
      setResult(data);
    }
    try {
      show(await read(cursor));
    } catch {
      setFailure({ cursor });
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
      {inventoryLabel ? (
        <p className="text-muted-foreground text-sm">
          {level === "campaigns" && connection.provider === "Google Ads"
            ? "Current campaign settings. A shared budget can fund several campaigns."
            : inventoryLabel.description}
        </p>
      ) : (
        <>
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
          <Label className="min-h-11 cursor-pointer">
            <input
              checked={daily}
              disabled={busy}
              onChange={(event) => {
                clear();
                setDaily(event.currentTarget.checked);
              }}
              type="checkbox"
            />
            Group by day
          </Label>
          {daily && (
            <p className="text-muted-foreground text-sm">
              Only days returned by the provider are shown.
            </p>
          )}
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
        {busy ? "Loading…" : (inventoryLabel?.button ?? "Run report")}
      </Button>
      {failure && (
        <>
          <p role="alert">
            {failure.repeated
              ? "The provider repeated report results. This batch was discarded to avoid double counting."
              : "Couldn’t load the report. Refresh the account list and try again."}
          </p>
          {failure.cursor && (
            <Button
              className="min-h-11"
              disabled={busy}
              onClick={() => load(failure.cursor)}
              variant="outline"
            >
              Retry next results
            </Button>
          )}
        </>
      )}
      {result && "ads" in result && <AdSettings inventory={result} />}
      {googleSettings && connection.provider === "Google Ads" && (
        <GoogleInventory
          client={connection.client}
          grantId={account.grantId}
          inventory={googleSettings}
          offset={offset}
          pageSize={pageSize}
          workspaceId={workspaceId}
        />
      )}
      {settings && <DeliverySettings inventory={settings} />}
      {page && (
        <>
          <p className="text-muted-foreground text-sm">
            {labels[page.level]} · {currency} · Retrieved{" "}
            {new Date(page.fetchedAt).toLocaleString()}
          </p>
          {summary && summary.count > 0 && (
            <p className="break-words text-sm tabular-nums">
              {page.nextCursor ? "Spend so far" : "Total spend"} ·{" "}
              {summary.spend === null
                ? "Unavailable (missing spend)"
                : currency + " " + summary.spend}{" "}
              · {summary.count} {summary.count === 1 ? "row" : "rows"}
            </p>
          )}
          {page.rows.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                className="min-h-11"
                onClick={() =>
                  downloadCsv(filename + ".csv", advertisingCsv(page))
                }
                variant="outline"
              >
                Export {page.rows.length}{" "}
                {page.rows.length === 1 ? "row" : "rows"} (CSV)
              </Button>
              <p className="text-muted-foreground text-sm">
                {page.nextCursor
                  ? "Exports this batch only. More results are available."
                  : "Exports this batch only."}
              </p>
            </div>
          )}
          {(page.nextCursor ||
            (summary && summary.count > page.rows.length)) && (
            <FullReportDownload
              filename={filename + "-full.csv"}
              read={async (cursor, signal) => {
                const data = await read(cursor, signal);
                if (!("rows" in data)) {
                  throw new Error("Expected a report page.");
                }
                return data;
              }}
            />
          )}
          {"account" in page && page.rows.length > 0 && (
            <p className="text-muted-foreground text-sm">
              Google Ads includes actions selected for conversion reporting.
              Credit can be fractional and values can change as conversions
              arrive.
            </p>
          )}
          {!page.rows.length && (
            <p>
              {summary?.count || page.nextCursor
                ? "No rows in this batch."
                : connection.provider + " returned no rows for these dates."}
            </p>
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
                key={reportRowKey(row)}
              >
                <h3 className="break-words font-medium">
                  {name || labels[page.level]} · {id}
                  {row.date && (
                    <time
                      className="block font-normal text-muted-foreground text-sm"
                      dateTime={row.date}
                    >
                      {row.date}
                    </time>
                  )}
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
                  {"conversions" in row && (
                    <>
                      <div>
                        <dt>Conversions</dt>
                        <dd className="break-all tabular-nums">
                          {row.conversions ?? "Unavailable"}
                        </dd>
                      </div>
                      <div>
                        <dt>Conversion value</dt>
                        <dd className="break-all tabular-nums">
                          {row.conversionsValue === null
                            ? "Unavailable"
                            : currency + " " + row.conversionsValue}
                        </dd>
                      </div>
                    </>
                  )}
                </dl>
                {"actions" in row && (
                  <details>
                    <summary className="min-h-11 cursor-pointer py-3 font-medium text-sm">
                      Actions by type
                    </summary>
                    {row.actions?.length ? (
                      <>
                        <p className="text-muted-foreground text-sm">
                          Action types can overlap. Compare each separately.
                        </p>
                        <ul className="divide-y text-sm">
                          {row.actions.map((action) => (
                            <li
                              className="space-y-1 break-all py-2 tabular-nums"
                              key={action.type}
                            >
                              <p className="font-medium">{action.type}</p>
                              <p>
                                {action.count === null
                                  ? "Count unavailable"
                                  : "Count " + action.count}
                              </p>
                              <p>
                                {action.value === null
                                  ? "Value unavailable"
                                  : "Value " + currency + " " + action.value}
                              </p>
                            </li>
                          ))}
                        </ul>
                      </>
                    ) : (
                      <p className="text-muted-foreground text-sm">
                        {row.actions
                          ? "No actions reported."
                          : "Action data unavailable."}
                      </p>
                    )}
                  </details>
                )}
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
