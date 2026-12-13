"use client";

import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@delulu/design-system/components/ui/card";
import { Icon } from "@delulu/design-system/providers/icon";
import {
  Comment01Icon,
  UserMultipleIcon,
  ViewIcon,
  WifiConnected01Icon,
} from "@delulu/icons";
import {
  reportsDeliveryInteractions,
  reportsImpressions,
} from "./metric-labels";

type Totals = import("@delulu/core/domain/analytics").InsightTotals;

interface AnalyticsStatCardsProps {
  platform: string;
  currentTotals: Totals | undefined;
  percentageChange: Totals | undefined;
  isLoading: boolean;
}

function formatNumber(n: number): string {
  if (n >= 1_000_000) {
    return `${(n / 1_000_000).toFixed(1)}M`;
  }
  if (n >= 1000) {
    return `${(n / 1000).toFixed(1)}K`;
  }
  return String(n);
}

function ChangeIndicator({ change }: { change: number | null }) {
  if (change === null) {
    return null;
  }
  const isPositive = change >= 0;
  return (
    <span
      className={`font-medium text-xs ${isPositive ? "text-green-600 dark:text-green-400" : "text-red-600 dark:text-red-400"}`}
    >
      {isPositive ? "+" : ""}
      {Number(change.toFixed(1))}%
    </span>
  );
}

export function AnalyticsStatCards({
  platform,
  currentTotals,
  percentageChange,
  isLoading,
}: AnalyticsStatCardsProps) {
  const v = (n: number | null | undefined) =>
    isLoading || n === undefined ? "..." : n === null ? "—" : formatNumber(n);

  const youtube = platform === "YOUTUBE";
  const facebook = platform === "FACEBOOK";
  const threads = platform === "THREADS";
  const usesImpressions = reportsImpressions(platform);
  const tiktok = platform === "TIKTOK";
  const byDelivery = reportsDeliveryInteractions(platform);
  const compact = byDelivery || threads || usesImpressions || tiktok;
  const stats = [
    ...(byDelivery
      ? []
      : [
          {
            label: tiktok
              ? "Lifetime views"
              : threads
                ? "Profile Views"
                : usesImpressions
                  ? "Impressions"
                  : "Views",
            value: v(
              threads ? currentTotals?.profileViews : currentTotals?.impressions
            ),
            change:
              (threads
                ? percentageChange?.profileViews
                : percentageChange?.impressions) ?? null,
            icon: ViewIcon,
            color: "text-blue-600 dark:text-blue-400",
          },
        ]),
    ...(compact
      ? []
      : youtube
        ? [
            {
              label: "Subscribers gained",
              value: v(currentTotals?.followersGained),
              change: percentageChange?.followersGained ?? null,
              icon: UserMultipleIcon,
              color: "text-blue-600 dark:text-blue-400",
            },
          ]
        : [
            {
              label: facebook ? "New follows" : "Reach",
              value: v(
                facebook ? currentTotals?.followersGained : currentTotals?.reach
              ),
              change:
                (facebook
                  ? percentageChange?.followersGained
                  : percentageChange?.reach) ?? null,
              icon: facebook ? UserMultipleIcon : WifiConnected01Icon,
              color: "text-purple-600 dark:text-purple-400",
            },
            {
              label: "Profile Views",
              value: v(currentTotals?.profileViews),
              change: percentageChange?.profileViews ?? null,
              icon: UserMultipleIcon,
              color: "text-orange-600 dark:text-orange-400",
            },
          ]),
    {
      label:
        tiktok || byDelivery
          ? "Lifetime interactions"
          : usesImpressions
            ? "Engagements"
            : "Interactions",
      value: v(currentTotals?.engagements),
      change: percentageChange?.engagements ?? null,
      icon: Comment01Icon,
      color: "text-muted-foreground",
    },
  ];

  return (
    <>
      {/* Mobile: compact grid */}
      <div
        className={
          byDelivery ? "grid md:hidden" : "grid grid-cols-2 gap-2 md:hidden"
        }
      >
        {stats.map((item) => (
          <div
            className="flex items-center gap-2.5 rounded-lg border px-3 py-2.5"
            key={item.label}
          >
            <Icon className={item.color} icon={item.icon} size={14} />
            <div className="min-w-0">
              <div className="flex items-baseline gap-1.5">
                <span className="font-semibold text-sm">{item.value}</span>
                <ChangeIndicator change={item.change} />
              </div>
              <span className="text-[11px] text-muted-foreground">
                {item.label}
              </span>
            </div>
          </div>
        ))}
      </div>

      {/* Desktop: full cards */}
      <div
        className={
          byDelivery
            ? "hidden md:grid"
            : compact
              ? "hidden grid-cols-2 gap-2 md:grid"
              : youtube
                ? "hidden grid-cols-3 gap-2 md:grid"
                : "hidden grid-cols-4 gap-2 md:grid"
        }
      >
        {stats.map((item) => (
          <Card key={item.label}>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="font-medium text-sm">
                {item.label}
              </CardTitle>
              <Icon className={item.color} icon={item.icon} size={16} />
            </CardHeader>
            <CardContent>
              <div className="flex items-baseline gap-2">
                <span className="font-bold text-2xl">{item.value}</span>
                <ChangeIndicator change={item.change} />
              </div>
            </CardContent>
          </Card>
        ))}
      </div>
    </>
  );
}
