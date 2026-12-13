"use client";

import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@delulu/design-system/components/ui/card";
import {
  type ChartConfig,
  ChartContainer,
  ChartDataTable,
  ChartDitherPattern,
  ChartTooltip,
  ChartTooltipContent,
  RechartsPrimitive,
} from "@delulu/design-system/components/ui/chart";
import {
  Tabs,
  TabsList,
  TabsTrigger,
} from "@delulu/design-system/components/ui/tabs";
import { useId, useState } from "react";
import type { InsightPoint } from "@/features/analytics/analytics-content";
import {
  reportsDeliveryInteractions,
  reportsImpressions,
} from "./metric-labels";

const { CartesianGrid, Area, AreaChart, XAxis, YAxis } = RechartsPrimitive;

interface EngagementChartProps {
  platform?: string;
  insights: readonly InsightPoint[];
  isLoading: boolean;
}

const chartConfig = {
  engagements: { label: "Interactions", color: "hsl(189, 80%, 40%)" },
  impressions: {
    label: "Views",
    color: "hsl(142, 76%, 36%)",
  },
  reach: {
    label: "Reach",
    color: "hsl(262, 83%, 58%)",
  },
  followersGained: { label: "New followers", color: "hsl(213, 90%, 50%)" },
  profileViews: {
    label: "Profile Views",
    color: "hsl(24, 95%, 53%)",
  },
} satisfies ChartConfig;

function formatDate(timestamp: string, short = false): string {
  const date = new Date(timestamp);
  if (short) {
    return date.toLocaleDateString("en-US", {
      timeZone: "UTC",
      month: "short",
      day: "numeric",
    });
  }
  return date.toLocaleDateString("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

type ChartPoint = Pick<
  InsightPoint,
  | "date"
  | "engagements"
  | "impressions"
  | "reach"
  | "profileViews"
  | "followersGained"
>;

export function aggregateWeekly(daily: readonly InsightPoint[]): ChartPoint[] {
  const weeks: ChartPoint[] = [];
  for (let start = 0; start < daily.length; start += 7) {
    const days = daily.slice(start, start + 7);
    const combine = (field: keyof typeof chartConfig) => {
      let total = 0;
      for (const day of days) {
        const value = day[field];
        if (value === null) {
          return null;
        }
        total += value;
      }
      // Unique accounts cannot be added across days. Show average daily reach.
      return field === "reach" ? Math.round(total / days.length) : total;
    };
    weeks.push({
      date: days[0]!.date,
      engagements: combine("engagements"),
      impressions: combine("impressions"),
      reach: combine("reach"),
      followersGained: combine("followersGained"),
      profileViews: combine("profileViews"),
    });
  }
  return weeks;
}

export function EngagementChart({
  insights,
  isLoading,
  platform,
}: EngagementChartProps) {
  const youtube = platform === "YOUTUBE";
  const usesImpressions = reportsImpressions(platform);
  const tiktok = platform === "TIKTOK";
  const byDelivery = reportsDeliveryInteractions(platform);
  const config =
    byDelivery || usesImpressions || tiktok
      ? {
          ...chartConfig,
          impressions: {
            ...chartConfig.impressions,
            label: tiktok ? "Lifetime views" : "Impressions",
          },
          engagements: {
            ...chartConfig.engagements,
            label:
              tiktok || byDelivery ? "Lifetime interactions" : "Engagements",
          },
        }
      : youtube
        ? {
            ...chartConfig,
            followersGained: {
              ...chartConfig.followersGained,
              label: "Subscribers gained",
            },
          }
        : chartConfig;
  const pattern = useId().replace(/:/g, "");
  const [granularity, setGranularity] = useState<"daily" | "weekly">("daily");

  const dailyData = insights.map((d) => ({
    date: d.date,
    engagements: d.engagements,
    impressions: d.impressions,
    reach: d.reach,
    followersGained: d.followersGained,
    profileViews: d.profileViews,
  }));

  const chartData =
    granularity === "weekly" ? aggregateWeekly(insights) : dailyData;

  const series = (
    Object.keys(chartConfig) as (keyof typeof chartConfig)[]
  ).filter(
    (key) =>
      (youtube ||
        tiktok ||
        byDelivery ||
        usesImpressions ||
        platform === "FACEBOOK" ||
        key !== "engagements") &&
      dailyData.some((point) => point[key] !== null)
  );
  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0">
        <CardTitle className="text-lg">
          {byDelivery
            ? "Posts by delivery date"
            : tiktok
              ? "Videos by publication date"
              : "Account activity"}
        </CardTitle>
        <Tabs
          onValueChange={(v) => setGranularity(v as "daily" | "weekly")}
          value={granularity}
        >
          <TabsList className="h-8">
            <TabsTrigger className="text-xs" value="daily">
              Daily
            </TabsTrigger>
            <TabsTrigger className="text-xs" value="weekly">
              Weekly
            </TabsTrigger>
          </TabsList>
        </Tabs>
      </CardHeader>
      <CardContent>
        {isLoading || series.length === 0 ? (
          <div className="flex h-64 items-center justify-center">
            <p className="text-muted-foreground text-sm">
              {isLoading ? "Loading chart data..." : "No data available yet"}
            </p>
          </div>
        ) : (
          <>
            {granularity === "weekly" && (
              <p className="text-muted-foreground text-sm">
                {(platform === "INSTAGRAM" || platform === "FACEBOOK") &&
                  "Weekly reach is the average daily reach. "}
                Gaps indicate missing observations.
              </p>
            )}
            <ChartContainer className="h-56 w-full" config={config}>
              <AreaChart accessibilityLayer data={chartData}>
                {series.map((key) => (
                  <ChartDitherPattern
                    color={`var(--color-${key})`}
                    id={`${pattern}-${key}`}
                    key={key}
                  />
                ))}
                <CartesianGrid strokeDasharray="3 3" vertical={false} />
                <XAxis
                  axisLine={false}
                  dataKey="date"
                  fontSize={11}
                  tickFormatter={(ts: string) => formatDate(ts, true)}
                  tickLine={false}
                />
                <YAxis
                  axisLine={false}
                  fontSize={11}
                  tickFormatter={(n: number) =>
                    n >= 1000 ? `${(n / 1000).toFixed(0)}K` : String(n)
                  }
                  tickLine={false}
                />
                <ChartTooltip
                  content={
                    <ChartTooltipContent
                      labelFormatter={(_, payload) => {
                        const item = payload?.[0]?.payload;
                        return item ? formatDate(item.date) : "";
                      }}
                    />
                  }
                />
                {series.map((key) => (
                  <Area
                    activeDot={{ r: 4 }}
                    dataKey={key}
                    dot={false}
                    fill={`url(#${pattern}-${key})`}
                    isAnimationActive={false}
                    key={key}
                    stroke={`var(--color-${key})`}
                    strokeWidth={2}
                    type="monotone"
                  />
                ))}
              </AreaChart>
            </ChartContainer>
            <ChartDataTable
              columns={[
                { key: "date", label: "Date" },
                ...series.map((key) => ({
                  key,
                  label:
                    key === "reach" && granularity === "weekly"
                      ? "Average daily reach"
                      : config[key].label,
                })),
              ]}
              data={chartData.map((point) => ({
                date: point.date,
                engagements: point.engagements ?? "—",
                followersGained: point.followersGained ?? "—",
                impressions: point.impressions ?? "—",
                reach: point.reach ?? "—",
                profileViews: point.profileViews ?? "—",
              }))}
              label="engagement"
            />
          </>
        )}
      </CardContent>
    </Card>
  );
}
