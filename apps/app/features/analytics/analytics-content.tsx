"use client";

import type {
  createAnalyticsEffects,
  ResourceEffectSuccess,
} from "@delulu/client";
import { insightsCsv, matchesInsightSelection } from "@delulu/client";
import { Badge } from "@delulu/design-system/components/ui/badge";
import { Button } from "@delulu/design-system/components/ui/button";
import { EmptyState } from "@delulu/design-system/components/ui/dither";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@delulu/design-system/components/ui/select";
import { socialDisplayNames } from "@delulu/design-system/lib/social-config";
import { Icon } from "@delulu/design-system/providers/icon";
import {
  Analytics01Icon,
  ArrowDataTransferHorizontalIcon,
  Loading03Icon,
} from "@delulu/icons";
import { lazy, Suspense } from "react";
import { AnalyticsStatCards } from "@/features/analytics/analytics-stat-cards";
import { OperationsError } from "@/features/workspace/query-state";
import { downloadCsv } from "@/shared/download-csv";
import { PageLoading } from "@/shell/loading";
import { AppLink as Link } from "@/shell/navigation/app-link";
import { PageSection, PageShell } from "@/shell/navigation/page-shell";
import { ReportDetails } from "./report-details";

const EngagementChart = lazy(() =>
  import("@/features/analytics/engagement-chart").then((module) => ({
    default: module.EngagementChart,
  }))
);

import { TopPostsList } from "@/features/analytics/top-posts-list";

type AnalyticsEffects = ReturnType<typeof createAnalyticsEffects>;
type InsightResource = ReturnType<AnalyticsEffects["insights"]>;
type Insights = ResourceEffectSuccess<InsightResource>;
export type InsightPoint = Insights["current"]["points"][number];
export type InsightPost = Insights["topPosts"][number];

interface AnalyticsContentProps {
  workspaceId: string;
  accounts: readonly {
    id: string;
    platform: string;
    username: string | null;
    displayName: string | null;
  }[];
  selectedProviderId: string;
  onSelectProvider: (id: string) => void;
  days: number;
  onChangeDays: (days: number) => void;
  insights: Insights | null;
  isLoading: boolean;
  isRefreshing: boolean;
  error: Error | null;
  onSync: () => void;
}

function formatSyncTime(timestamp: string | undefined): string {
  if (!timestamp) {
    return "Never synced";
  }
  return `Synced ${new Date(timestamp).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  })}`;
}

export function AnalyticsContent({
  workspaceId,
  accounts,
  selectedProviderId,
  onSelectProvider,
  days,
  onChangeDays,
  insights: report,
  isLoading,
  isRefreshing,
  error: loadError,
  onSync,
}: AnalyticsContentProps) {
  if (isLoading && accounts.length === 0) {
    return <PageLoading label="Loading analytics" />;
  }

  // No accounts connected
  if (accounts.length === 0) {
    return (
      <PageShell
        description="Track reach, engagement, and your top-performing posts."
        page="Analytics"
        pages={[]}
      >
        <EmptyState
          description="Connect Facebook Pages, Google Business Profile, Instagram, LinkedIn, Pinterest, Threads, TikTok, X or YouTube to start tracking analytics."
          title="No accounts connected"
        />
      </PageShell>
    );
  }

  const platform =
    accounts
      .find((account) => account.id === selectedProviderId)
      ?.platform.toUpperCase() ?? "INSTAGRAM";
  const mismatch =
    report &&
    (report.reporting.platform !== platform ||
      !matchesInsightSelection(report, workspaceId, selectedProviderId, days));
  const insights = mismatch ? null : report;
  const error =
    loadError ??
    (mismatch
      ? Object.assign(new Error("Analytics report selection mismatch"), {
          _tag: "AnalyticsSelectionError",
        })
      : null);
  const youtube = platform === "YOUTUBE";
  const threads = platform === "THREADS";
  const reconnect =
    (youtube ||
      threads ||
      platform === "GOOGLE_BUSINESS" ||
      platform === "TIKTOK" ||
      platform === "LINKEDIN" ||
      platform === "PINTEREST" ||
      platform === "FACEBOOK") &&
    error &&
    "_tag" in error &&
    error._tag === "AnalyticsProviderError" &&
    "retryable" in error &&
    !error.retryable;

  return (
    <PageShell
      actions={
        <div className="flex items-center gap-2">
          <span className="hidden text-muted-foreground text-xs sm:inline">
            {formatSyncTime(insights?.cachedAt)}
          </span>
          {insights?.stale && (
            <Badge className="text-xs" variant="secondary">
              Cached data
            </Badge>
          )}
          <Button
            disabled={
              !insights ||
              !!error ||
              isRefreshing ||
              isLoading ||
              !selectedProviderId
            }
            onClick={() => {
              if (!insights) {
                return;
              }
              downloadCsv(
                platform.toLowerCase() +
                  "-insights-" +
                  insights.current.since +
                  ".csv",
                insightsCsv(workspaceId, selectedProviderId, insights)
              );
            }}
            variant="outline"
          >
            Export CSV
          </Button>
          <Button
            disabled={isRefreshing || !selectedProviderId}
            onClick={onSync}
            size="sm"
            variant="outline"
          >
            <Icon
              className={isRefreshing ? "animate-spin" : ""}
              icon={
                isRefreshing ? Loading03Icon : ArrowDataTransferHorizontalIcon
              }
              size={14}
            />
            {isRefreshing ? "Refreshing..." : "Refresh"}
          </Button>
        </div>
      }
      description="Track reach, engagement, and your top-performing posts."
      page="Analytics"
      pages={[]}
    >
      {/* Account + period controls */}
      <div className="flex flex-wrap items-center gap-2">
        {/* Account selector */}
        <Select onValueChange={onSelectProvider} value={selectedProviderId}>
          <SelectTrigger
            aria-label="Reporting account"
            className="w-full sm:w-64"
          >
            <SelectValue placeholder="Select account" />
          </SelectTrigger>
          <SelectContent>
            {accounts.map((account) => (
              <SelectItem key={account.id} value={account.id}>
                {socialDisplayNames[
                  account.platform.toUpperCase() as keyof typeof socialDisplayNames
                ] ?? account.platform}{" "}
                · @{account.username || account.displayName || "account"}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        {/* Period selector */}
        <Select
          onValueChange={(v) => onChangeDays(Number(v))}
          value={String(days)}
        >
          <SelectTrigger
            aria-label="Reporting period"
            className="w-full sm:w-36"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="7">Last 7 days</SelectItem>
            <SelectItem value="30">Last 30 days</SelectItem>
            <SelectItem value="90">Last 90 days</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {error ? (
        <div className="space-y-3">
          <OperationsError error={error} onRetry={onSync} />
          {reconnect && (
            <p className="text-sm">
              Check this channel’s reporting permissions in{" "}
              <Link className="underline" href="/socials">
                Connected accounts
              </Link>
              . Reconnect {socialDisplayNames[platform]} with analytics access
              if needed.
            </p>
          )}
        </div>
      ) : (
        <>
          {/* Stat cards */}
          <AnalyticsStatCards
            currentTotals={insights?.current.totals}
            isLoading={isLoading}
            percentageChange={insights?.percentageChange}
            platform={platform}
          />

          {insights && (
            <p className="text-muted-foreground text-sm">
              {insights.current.since} to {insights.current.until} (exclusive),{" "}
              {insights.reporting.timeZone === "America/Los_Angeles"
                ? "Pacific time"
                : insights.reporting.timeZone}
              .
              {platform === "FACEBOOK" &&
                " Page content views include Stories and ads. Individual Story metrics are unavailable here. Interactions cover post engagements. Recent posts are ranked by lifetime reactions."}
              {platform === "GOOGLE_BUSINESS" &&
                " Impressions combine Maps and Search across desktop and mobile. Engagements count website clicks, call clicks and direction requests. Google does not provide post rankings."}
              {platform === "TIKTOK" &&
                " Lifetime views, likes, comments and shares are grouped by video publication date. Older videos have had longer to accumulate interactions. The report covers up to 100 public videos per period."}
              {platform === "TWITTER" &&
                " Each period covers up to 100 recent posts as of its end. Reposts are excluded. The two periods may cover different posts."}
              {platform === "FARCASTER" &&
                " Lifetime likes, replies and recasts are grouped by workspace delivery date. Each period covers up to 25 recent casts."}
              {platform === "BLUESKY" &&
                " Lifetime likes, replies, reposts and quotes are grouped by workspace delivery date. Each period covers up to 25 recent public posts. Threads count only their first post."}
              {platform === "LINKEDIN" &&
                " Interactions include reactions or Page likes, comments and shares. Rankings only include posts published through this workspace."}
              {platform === "PINTEREST" &&
                " Organic impressions and engagements include only your Pins. Estimates and processing days are excluded."}
              {threads &&
                " Threads reports daily profile views and period totals for likes, top-level replies, reposts and quotes."}
              {youtube &&
                " Interactions count likes, comments and shares. YouTube may delay recent days."}{" "}
              A dash means the provider did not return a complete value. Changes
              require a nonzero previous value.
              {insights.current.missing?.reach === "unique_reach_unavailable" &&
                " Unique reach cannot be added across reporting periods."}
              {insights.previous.missing?.reach === "outside_history" &&
                " The previous period falls outside the available history."}
            </p>
          )}
          {insights && (
            <ReportDetails key={selectedProviderId} report={insights} />
          )}
          {/* Engagement chart */}
          <PageSection>
            <Suspense fallback={<PageLoading label="Loading chart" />}>
              <EngagementChart
                insights={insights?.current.points ?? []}
                isLoading={isLoading}
                platform={platform}
              />
            </Suspense>
          </PageSection>

          {platform !== "GOOGLE_BUSINESS" && (
            <PageSection>
              <TopPostsList
                isLoading={isLoading}
                key={selectedProviderId}
                platform={platform}
                posts={insights?.topPosts ?? []}
                ranking={insights?.reporting.ranking}
                timeZone={insights?.reporting.timeZone ?? "UTC"}
              />
            </PageSection>
          )}
        </>
      )}
    </PageShell>
  );
}
