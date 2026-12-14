import type { GoogleAdMetrics, MetaAdReport } from "@delulu/client";

type Identity =
  | Pick<MetaAdReport["rows"][number], "id">
  | Pick<GoogleAdMetrics["rows"][number], "campaignId" | "adGroupId" | "adId">;

export function reportRowKey(row: Identity) {
  if ("id" in row) {
    return row.id;
  }
  if (row.adId) {
    return row.adGroupId + "/" + row.adId;
  }
  return row.adGroupId ?? row.campaignId ?? "account";
}

// One report run retains only entity keys and cursors. Reject a whole batch
// before recording any of it so a corrected retry can reuse its valid rows.
export function createReportHistory() {
  const seen = new Set<string>();
  const cursors = new Set<string>();
  return ({
    rows,
    nextCursor,
  }: {
    rows: readonly Identity[];
    nextCursor: string | null;
  }) => {
    if (nextCursor && cursors.has(nextCursor)) {
      return false;
    }
    const batch = new Set<string>();
    for (const row of rows) {
      const key = reportRowKey(row);
      if (batch.has(key) || seen.has(key)) {
        return false;
      }
      batch.add(key);
    }
    for (const key of batch) {
      seen.add(key);
    }
    if (nextCursor) {
      cursors.add(nextCursor);
    }
    return true;
  };
}
