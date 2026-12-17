"use client";

import { isDestinationLink } from "@delulu/core/publishing/destination-link";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@delulu/design-system/components/ui/card";
import { Icon } from "@delulu/design-system/providers/icon";
import {
  Comment01Icon,
  Image01Icon,
  UserMultipleIcon,
  ViewIcon,
} from "@delulu/icons";
import type { InsightPost } from "@/features/analytics/analytics-content";
import { AppLink } from "@/shell/navigation/app-link";
import {
  reportsDeliveryInteractions,
  reportsImpressions,
} from "./metric-labels";

interface TopPostsListProps {
  platform: string;
  timeZone: string;
  ranking?: string;
  posts: readonly InsightPost[];
  isLoading: boolean;
}

function formatNumber(n: number | null | undefined): string {
  if (n === undefined || n === null) {
    return "—";
  }
  if (n >= 1_000_000) {
    return `${(n / 1_000_000).toFixed(1)}M`;
  }
  if (n >= 1000) {
    return `${(n / 1000).toFixed(1)}K`;
  }
  return String(n);
}

function DeliveryReceipt({
  id,
  receipt,
}: {
  id: string;
  receipt: NonNullable<InsightPost["receipt"]>;
}) {
  return (
    <details className="border-t px-3 text-sm">
      <summary className="min-h-11 cursor-pointer py-3 font-medium focus-visible:outline-ring">
        Delivery receipt
      </summary>
      <section aria-label="Delivery receipt" className="space-y-2 pb-2">
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2">
          {[
            ["Platform post ID", id],
            ["Workspace post ID", receipt.postId],
            ["Target ID", receipt.targetId],
          ].map(([label, value]) => (
            <div className="contents" key={label}>
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="select-all break-all font-mono">{value}</dd>
            </div>
          ))}
        </dl>
        <AppLink
          className="inline-flex min-h-11 items-center font-medium underline underline-offset-4"
          href={`/post/${encodeURIComponent(receipt.postId)}`}
          prefetch={false}
        >
          Open workspace post
        </AppLink>
      </section>
    </details>
  );
}

export function TopPostsList({
  posts,
  isLoading,
  platform,
  ranking,
  timeZone,
}: TopPostsListProps) {
  const date = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone,
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg">{ranking ?? "Top posts"}</CardTitle>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <div className="flex h-32 items-center justify-center">
            <p className="text-muted-foreground text-sm">Loading posts...</p>
          </div>
        ) : posts.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12">
            <div className="mb-4 rounded-full bg-muted/50 p-4">
              <Icon
                className="text-muted-foreground"
                icon={Image01Icon}
                size={24}
              />
            </div>
            <p className="text-muted-foreground">No post data yet</p>
            <p className="text-muted-foreground text-sm">
              Post insights will appear after syncing
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            {posts.map((post) => {
              const link =
                post.permalink && isDestinationLink(post.permalink)
                  ? post.permalink
                  : undefined;
              return (
                <div
                  className="overflow-hidden rounded-lg border"
                  key={post.id}
                >
                  <a
                    className="flex items-center gap-3 p-3 transition-colors [&[href]]:hover:bg-muted/50"
                    href={link}
                    rel="noopener noreferrer"
                    target="_blank"
                  >
                    {/* Thumbnail */}
                    <div className="h-12 w-12 flex-shrink-0 overflow-hidden rounded-md bg-muted">
                      <div className="flex h-full w-full items-center justify-center">
                        <Icon
                          className="text-muted-foreground"
                          icon={Image01Icon}
                          size={16}
                        />
                      </div>
                    </div>

                    {/* Caption + date */}
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm">
                        {post.caption ||
                          (platform === "LINKEDIN"
                            ? "LinkedIn post"
                            : "No caption")}
                      </p>
                      <div className="flex items-center gap-2">
                        <span className="text-muted-foreground text-xs">
                          {post.publishedAt &&
                            date.format(new Date(post.publishedAt))}
                        </span>
                        {post.mediaType === "VIDEO" && (
                          <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                            {platform === "INSTAGRAM" ? "Reel" : "Video"}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Metrics */}
                    <div className="flex flex-shrink-0 items-center gap-3 text-muted-foreground text-xs">
                      {!reportsDeliveryInteractions(platform) && (
                        <span className="flex items-center gap-1">
                          <Icon icon={ViewIcon} size={12} />
                          <span className="sr-only">
                            {reportsImpressions(platform)
                              ? "Impressions "
                              : "Views "}
                          </span>
                          {formatNumber(post.impressions)}
                        </span>
                      )}{" "}
                      {(platform === "INSTAGRAM" ||
                        platform === "FACEBOOK") && (
                        <span className="flex items-center gap-1">
                          <Icon icon={UserMultipleIcon} size={12} />
                          <span className="sr-only">Accounts reached </span>
                          {formatNumber(post.reach)}
                        </span>
                      )}{" "}
                      <span className="flex items-center gap-1">
                        <Icon icon={Comment01Icon} size={12} />
                        <span className="sr-only">
                          {platform === "FACEBOOK"
                            ? "Reactions "
                            : "Interactions "}
                        </span>
                        {formatNumber(post.engagements)}
                      </span>
                    </div>
                  </a>
                  {post.receipt && (
                    <DeliveryReceipt id={post.id} receipt={post.receipt} />
                  )}
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
