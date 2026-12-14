import type { GoogleAdMetrics, MetaAdReport } from "@delulu/client";

type Entity =
  | Pick<MetaAdReport["rows"][number], "id">
  | Pick<GoogleAdMetrics["rows"][number], "campaignId" | "adGroupId" | "adId">;

type Identity = Entity & { date?: string };
export function reportRowKey(row: Identity) {
  const key = entityKey(row);
  return row.date ? row.date + "/" + key : key;
}
function entityKey(row: Entity) {
  if ("id" in row) {
    return row.id;
  }
  if (row.adId) {
    return row.adGroupId + "/" + row.adId;
  }
  return row.adGroupId ?? row.campaignId ?? "account";
}

export interface SpendSummary {
  count: number;
  spend: string | null;
}

// Both contracts supply nonnegative decimal strings. Keep the most precise
// scale across pages, including trailing zeroes on Google Ads micros.
function spendAccumulator() {
  let amount = BigInt(0);
  let scale = 0;
  let missing = false;
  return (rows: readonly { spend: string | null }[]) => {
    for (const { spend } of rows) {
      if (spend === null) {
        missing = true;
        break;
      }
      const [whole, fraction = ""] = spend.split(".");
      if (fraction.length > scale) {
        amount *= BigInt(10) ** BigInt(fraction.length - scale);
        scale = fraction.length;
      }
      amount += BigInt(whole + fraction.padEnd(scale, "0"));
    }
    if (missing) {
      return null;
    }
    const digits = amount.toString().padStart(scale + 1, "0");
    return scale
      ? digits.slice(0, -scale) + "." + digits.slice(-scale)
      : digits;
  };
}

// Validate the entire batch first so a retry can reuse its valid rows.
export function createReportHistory() {
  const addSpend = spendAccumulator();
  const seen = new Set<string>();
  const cursors = new Set<string>();
  return ({
    rows,
    nextCursor,
  }: {
    rows: readonly (Identity & { spend: string | null })[];
    nextCursor: string | null;
  }): SpendSummary | null => {
    if (nextCursor && cursors.has(nextCursor)) {
      return null;
    }
    const batch = new Set<string>();
    for (const row of rows) {
      const key = reportRowKey(row);
      if (batch.has(key) || seen.has(key)) {
        return null;
      }
      batch.add(key);
    }
    for (const key of batch) {
      seen.add(key);
    }
    if (nextCursor) {
      cursors.add(nextCursor);
    }
    return { count: seen.size, spend: seen.size ? addSpend(rows) : null };
  };
}
