import { csvLine } from "./csv.js";
import type { GoogleAdMetrics } from "./google-ads.js";
import type { MetaAdReport } from "./meta-consent.js";

/** One authorized provider response. Never include the continuation token. */
export function advertisingCsv(
  report: GoogleAdMetrics | MetaAdReport,
  { header = true } = {}
) {
  const common = [
    "provider",
    "account_id",
    "manager_id",
    "test_account",
    "currency",
    "time_zone",
    "level",
    "since",
    "until_inclusive",
    "fetched_at",
    "has_more",
  ];
  const period = [
    report.level,
    report.since,
    report.until,
    new Date(report.fetchedAt).toISOString(),
    !!report.nextCursor,
  ];
  const metrics = ["spend", "impressions", "clicks"];
  const lines: string[] = [];
  if ("account" in report) {
    const account = report.account;
    lines.push(
      csvLine([
        ...common,
        "campaign_id",
        "campaign_name",
        "ad_group_id",
        "ad_group_name",
        "ad_id",
        "ad_name",
        "ad_type",
        ...metrics,
        "cost_micros",
        "conversions",
        "conversions_value",
        ...(report.breakdown ? ["date"] : []),
      ])
    );
    for (const row of report.rows) {
      lines.push(
        csvLine([
          "google_ads",
          account.customerId,
          account.loginCustomerId,
          account.testAccount,
          account.currency,
          account.timeZone,
          ...period,
          row.campaignId,
          row.campaignName,
          row.adGroupId,
          row.adGroupName,
          row.adId,
          row.adName,
          row.adType,
          row.spend,
          row.impressions,
          row.clicks,
          row.costMicros,
          row.conversions,
          row.conversionsValue,
          ...(report.breakdown ? [row.date ?? null] : []),
        ])
      );
    }
  } else {
    lines.push(
      csvLine([
        ...common,
        "entity_id",
        "name",
        "campaign_id",
        "ad_set_id",
        ...metrics,
        "attribution_setting",
        "actions_json",
        ...(report.breakdown ? ["date"] : []),
      ])
    );
    for (const row of report.rows) {
      // Keep overlapping action types in one cell so summing spend never double counts.
      lines.push(
        csvLine([
          "meta",
          report.accountId,
          null,
          null,
          report.currency,
          report.timeZone,
          ...period,
          row.id,
          row.name,
          row.campaignId,
          row.adSetId,
          row.spend,
          row.impressions,
          row.clicks,
          row.attributionSetting,
          row.actions === null ? null : JSON.stringify(row.actions),
          ...(report.breakdown ? [row.date ?? null] : []),
        ])
      );
    }
  }
  if (!header) {
    lines.shift();
  }
  return lines.length ? lines.join("\r\n") + "\r\n" : "";
}
