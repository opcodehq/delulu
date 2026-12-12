"use client";

import type {
  createAnalyticsEffects,
  ResourceEffectSuccess,
} from "@delulu/client";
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
import { Icon } from "@delulu/design-system/providers/icon";
import {
  Analytics01Icon,
  ArrowDataTransferHorizontalIcon,
  Loading03Icon,
} from "@delulu/icons";
import { lazy, Suspense } from "react";
import { AnalyticsStatCards } from "@/features/analytics/analytics-stat-cards";
import { OperationsError } from "@/features/workspace/query-state";
import { PageLoading } from "@/shell/loading";
import { AppLink as Link } from "@/shell/navigation/app-link";
import { PageSection, PageShell } from "@/shell/navigation/page-shell";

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
  accounts,
  selectedProviderId,
  onSelectProvider,
  days,
  onChangeDays,
  insights,
  isLoading,
  isRefreshing,
  error,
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
          description="Connect Instagram or YouTube to start tracking analytics."
          title="No accounts connected"
        />
      </PageShell>
    );
  }

  const youtube =
    accounts
      .find((account) => account.id === selectedProviderId)
      ?.platform.toUpperCase() === "YOUTUBE";
  const reconnect =
    youtube &&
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
                {account.platform.toUpperCase() === "YOUTUBE"
                  ? "YouTube"
                  : "Instagram"}{" "}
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
              . Reconnect YouTube with analytics access if needed.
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
            youtube={youtube}
          />

          {insights && (
            <p className="text-muted-foreground text-sm">
              {insights.current.since} to {insights.current.until} (exclusive),{" "}
              {youtube ? "Pacific time" : "UTC"}.
              {youtube &&
                " Interactions count likes, comments and shares. YouTube may delay recent days."}{" "}
              A dash means the provider did not return a complete value. Changes
              require a nonzero previous value.
              {insights.current.missing?.reach === "unique_reach_unavailable" &&
                " Unique reach is unavailable across multiple reporting windows."}
              {insights.previous.missing?.reach === "outside_history" &&
                " The previous period falls outside the available history."}
            </p>
          )}
          {/* Engagement chart */}
          <PageSection>
            <Suspense fallback={<PageLoading label="Loading chart" />}>
              <EngagementChart
                insights={insights?.current.points ?? []}
                isLoading={isLoading}
                youtube={youtube}
              />
            </Suspense>
          </PageSection>

          {/* Top posts */}
          <PageSection>
            <TopPostsList
              isLoading={isLoading}
              posts={insights?.topPosts ?? []}
              youtube={youtube}
            />
          </PageSection>
        </>
      )}
    </PageShell>
  );
}
