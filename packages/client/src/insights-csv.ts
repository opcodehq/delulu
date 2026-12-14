import type {
  InsightTotals,
  LiveInsights,
} from "@delulu/core/domain/analytics";

import { type Cell, csvLine } from "./csv.js";

const metrics = (value: InsightTotals) => ({
  impressions: value.impressions,
  engagements: value.engagements,
  reach: value.reach,
  followers_gained: value.followersGained,
  profile_views: value.profileViews,
});
export function matchesInsightSelection(
  report: LiveInsights,
  workspaceId: string,
  connectionId: string,
  windowDays?: number
) {
  const selection = report.reporting;
  return (
    selection.workspaceId === workspaceId &&
    selection.connectionId === connectionId &&
    (windowDays === undefined || selection.windowDays === windowDays)
  );
}

/** Export a single authorized snapshot. Keep unsupported values blank and measured zeros numeric. */
export function insightsCsv(
  workspaceId: string,
  connectionId: string,
  report: LiveInsights
) {
  if (!matchesInsightSelection(report, workspaceId, connectionId)) {
    throw new Error(
      "The report belongs to a different workspace or connection."
    );
  }
  const { reporting, stale, cachedAt } = report;
  const columns = [
    "workspace_id",
    "connection_id",
    "platform",
    "time_zone",
    "stale",
    "cached_at",
    "period",
    "row_type",
    "since",
    "until_exclusive",
    "date",
    "impressions",
    "engagements",
    "reach",
    "followers_gained",
    "profile_views",
    "platform_post_id",
    "post_id",
    "target_id",
    "published_at",
    "media_type",
    "permalink",
    "caption",
    "ranking",
    "definitions",
    "missing",
    "window_days",
    "history_start",
  ] as const;
  type Row = Partial<Record<(typeof columns)[number], Cell>>;
  const lines = [columns.join(",")];
  function append(period: "current" | "previous", kind: string, fields: Row) {
    const row: Row = {
      workspace_id: workspaceId,
      connection_id: connectionId,
      platform: reporting.platform,
      time_zone: reporting.timeZone,
      window_days: reporting.windowDays,
      history_start: reporting.historyStart,
      stale,
      cached_at: cachedAt,
      period,
      row_type: kind,
      since: report[period].since,
      until_exclusive: report[period].until,
      ...fields,
    };
    lines.push(csvLine(columns.map((column) => row[column])));
  }
  for (const label of ["current", "previous"] as const) {
    const period = report[label];
    append(label, "total", {
      ...metrics(period.totals),
      ranking: reporting.ranking,
      definitions: JSON.stringify(reporting.definitions),
      missing: JSON.stringify(period.missing ?? {}),
    });
    for (const point of period.points) {
      append(label, "day", { date: point.date, ...metrics(point) });
    }
  }
  append("current", "percentage_change", metrics(report.percentageChange));
  for (const post of report.topPosts) {
    append("current", "post", {
      impressions: post.impressions,
      engagements: post.engagements,
      reach: post.reach,
      platform_post_id: post.id,
      post_id: post.receipt?.postId,
      target_id: post.receipt?.targetId,
      published_at: post.publishedAt,
      media_type: post.mediaType,
      permalink: post.permalink,
      caption: post.caption,
      ranking: reporting.ranking,
    });
  }
  return lines.join("\r\n") + "\r\n";
}
