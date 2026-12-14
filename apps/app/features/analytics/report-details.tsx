import type {
  InsightPeriod,
  InsightTotals,
  LiveInsights,
} from "@delulu/core/domain/analytics";

const explanations = {
  incomplete_period: "Incomplete period",
  not_reported: "Not reported",
  outside_history: "Outside available history",
  unique_reach_unavailable: "Unique reach cannot be added across days",
} satisfies Record<NonNullable<InsightPeriod["missing"]>[string], string>;
const fields = [
  "impressions",
  "engagements",
  "reach",
  "followersGained",
  "profileViews",
] as const satisfies readonly (keyof InsightTotals)[];

function freshness(seconds: number) {
  const unit =
    seconds % 3600 === 0 ? "hour" : seconds % 60 === 0 ? "minute" : "second";
  const value = seconds / (unit === "hour" ? 3600 : unit === "minute" ? 60 : 1);
  return new Intl.NumberFormat("en-US", {
    style: "unit",
    unit,
    unitDisplay: "long",
  }).format(value);
}

function count(period: InsightPeriod, field: keyof InsightTotals) {
  const value = period.totals[field];
  if (value !== null) {
    return value.toLocaleString("en-US");
  }
  const reason = period.missing?.[field];
  return reason ? explanations[reason] : "Not available";
}

export function ReportDetails({ report }: { report: LiveInsights }) {
  const { reporting, current, previous } = report;
  const metrics = fields.filter(
    (field) =>
      reporting.definitions[field] &&
      reporting.definitions[field] !== "Unavailable"
  );
  return (
    <details className="rounded-lg border text-sm">
      <summary className="min-h-11 cursor-pointer rounded-lg px-4 py-3 font-medium focus-visible:outline-2 focus-visible:outline-ring">
        Report details
      </summary>
      <section aria-label="Report details" className="space-y-3 border-t p-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <p className="font-medium">Current period</p>
            <p className="text-muted-foreground tabular-nums">
              {current.since} to {current.until}
            </p>
          </div>
          <div>
            <p className="font-medium">Previous period</p>
            <p className="text-muted-foreground tabular-nums">
              {previous.since} to {previous.until}
            </p>
          </div>
        </div>
        <p className="text-muted-foreground">
          Daily counts use {reporting.timeZone}. Both periods exclude the end
          date. Each period can cover up to {reporting.maxWindowDays} days.
          {reporting.historyStart && (
            <> Account history starts on {reporting.historyStart}.</>
          )}
        </p>
        {metrics.map((field) => (
          <fieldset
            className="grid min-w-0 grid-cols-2 gap-3 border-t pt-1"
            key={field}
          >
            <legend className="max-w-full pr-3 font-medium">
              {reporting.definitions[field]}
            </legend>
            <div>
              <p className="text-muted-foreground">Current</p>
              <p className="tabular-nums">{count(current, field)}</p>
            </div>
            <div>
              <p className="text-muted-foreground">Previous</p>
              <p className="tabular-nums">{count(previous, field)}</p>
            </div>
          </fieldset>
        ))}
        <p className="border-t pt-3 text-muted-foreground">
          Reports stay fresh for {freshness(reporting.freshSeconds)}.{" "}
          {report.stale
            ? "Refresh failed. Showing the last saved report. "
            : ""}
          Oldest data saved at{" "}
          <time dateTime={report.cachedAt}>
            {new Date(report.cachedAt).toLocaleString("en-US", {
              timeZone: "UTC",
              timeZoneName: "short",
            })}
          </time>
          .
        </p>
      </section>
    </details>
  );
}
