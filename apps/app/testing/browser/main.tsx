/// <reference types="vite/client" />

import { createBrandDomainClient } from "@delulu/client";
import { lazy, Suspense } from "react";
import ExtensionAuthSuccessPage from "@/app/extension-auth-success/page";
import { FacebookPageSelect } from "@/app/facebook-page-select/facebook-page-select";
import { GoogleBusinessLocationSelect } from "@/app/google-business-location-select/google-business-location-select";
import { LinkedInAccountSelect } from "@/app/linkedin-account-select/linkedin-account-select";
import "@/app/styles.css";
import { DesignSystemProvider } from "@delulu/design-system";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { createRoot } from "react-dom/client";
import { AgencyBillingClient } from "@/features/agency/agency-billing-client";
import { AgencyClient } from "@/features/agency/agency-client";
import { AgencyCustomersClient } from "@/features/agency/agency-customers-client";
import { AgencyInvitationClient } from "@/features/agency/agency-invitation-client";
import { AnalyticsClient } from "@/features/analytics/analytics-client";
import { ArticlesClient } from "@/features/articles/articles-client";
import { FlowBuilder } from "@/features/automations/flow-builder/flow-builder";
import { CancellationFlow } from "@/features/billing/cancellation-flow";
import { ChannelMessagesClient } from "@/features/channel-messages/channel-messages-client";
import ConnectedAccounts from "@/features/connections/connected-accounts";
import { DashboardClient } from "@/features/dashboard/dashboard-client";
import { OrganizationSettings } from "@/features/organization/organization-settings";
import { BulkUploadPage } from "@/features/publishing/bulk-upload/bulk-upload-page";
import { CalendarClient } from "@/features/publishing/calendar/calendar-client";
import { PostCreator } from "@/features/publishing/editor/post-creator";
import PostsClient from "@/features/publishing/posts/posts-client";
import { StoreProvider } from "@/features/publishing/store-provider";
import { SharedPostPage } from "@/features/sharing/shared-post-page";
import { AppShell } from "@/shell/app-shell";
import { PageLoading } from "@/shell/loading";
import { PublicBrandPreview } from "@/testing/browser/brand-preview";
import { ControlPreview } from "@/testing/browser/control-preview";
import { DmPreview } from "@/testing/browser/dm-preview";
import { installFixtures, pending, requests } from "@/testing/browser/fixtures";
import { GoogleAdsPreview } from "@/testing/browser/google-ads-preview";
import { MetaPreview } from "@/testing/browser/meta-preview";
import { navigate, usePathname } from "@/testing/browser/navigation";
import { TwitterEditorFixture } from "@/testing/browser/twitter-preview";

installFixtures();
document.body.dataset.density = "compact";
document.body.dataset.texture = "dither";
Object.assign(window, {
  fixtureRequests: requests,
  fixtureBuildMode: import.meta.env.DEV ? "development" : "built preview",
});
const EngagementChart = lazy(() =>
  import("@/features/analytics/engagement-chart").then((module) => ({
    default: module.EngagementChart,
  }))
);
const chartPoints = Array.from({ length: 30 }, (_, i) => ({
  date: new Date(Date.UTC(2026, 8, i + 1)).toISOString(),
  impressions: 80 + i * 12 + (i % 3) * 40,
  reach: i === 8 ? null : 40 + i * 8,
  profileViews: 10 + i * 2,
  engagements: 12 + i,
  followersGained: i % 5,
}));
function ChartPreview() {
  return (
    <main className="space-y-4 p-4">
      <h1 className="font-semibold text-base">Chart fixtures</h1>
      <Suspense fallback={<p>Loading chart</p>}>
        <EngagementChart insights={chartPoints} isLoading={false} />
      </Suspense>
    </main>
  );
}
const domains = createBrandDomainClient({
  baseUrl: location.origin,
  getToken: () => "fixture",
});
function App() {
  const route = usePathname();
  return (
    <DesignSystemProvider>
      <NuqsTestingAdapter
        hasMemory
        onUrlUpdate={({ queryString, options }) => {
          const update =
            options.history === "push" ? "pushState" : "replaceState";
          history[update](null, "", `${location.pathname}${queryString}`);
        }}
        searchParams={location.search}
      >
        {route === "/__google-ads" ? (
          <GoogleAdsPreview />
        ) : route === "/__meta" ? (
          <MetaPreview />
        ) : route.startsWith("/b/") ? (
          <PublicBrandPreview key={route} path={route.slice(3)} />
        ) : route.startsWith("/share/") ? (
          <SharedPostPage token={route.slice("/share/".length)} />
        ) : route === "/google-business-location-select" ? (
          <GoogleBusinessLocationSelect />
        ) : route === "/facebook-page-select" ? (
          <FacebookPageSelect />
        ) : route === "/linkedin-account-select" ? (
          <LinkedInAccountSelect />
        ) : route === "/extension-auth-success" ? (
          <ExtensionAuthSuccessPage />
        ) : (
          <AppShell>
            {route === "/__twitter" ? (
              <TwitterEditorFixture />
            ) : route === "/__dm" ? (
              <DmPreview />
            ) : route === "/__controls" ? (
              <ControlPreview />
            ) : route === "/__loader" ? (
              <PageLoading label="Loading Delulu" />
            ) : route === "/__charts" ? (
              <ChartPreview />
            ) : route === "/socials" ? (
              <ConnectedAccounts />
            ) : route === "/bulk-upload" ? (
              <BulkUploadPage />
            ) : route === "/post" || route.startsWith("/post/") ? (
              <StoreProvider>
                <PostCreator
                  postId={
                    route.startsWith("/post/")
                      ? route.slice("/post/".length)
                      : undefined
                  }
                />
              </StoreProvider>
            ) : route === "/organization" ? (
              <OrganizationSettings />
            ) : route.startsWith("/agency/retention-preview/") ? (
              <main className="max-w-2xl p-4">
                <h1>Account retention</h1>
                <CancellationFlow agencyId={route.split("/").at(-1)} />
              </main>
            ) : route === "/__domains" ? (
              <AgencyClient domains={domains} />
            ) : route === "/agency" ? (
              <AgencyClient />
            ) : route === "/articles" ||
              route === "/articles/wordpress-callback" ||
              route === "/articles/shopify-callback" ||
              route === "/articles/wix-callback" ||
              route === "/articles/webflow-callback" ? (
              <ArticlesClient />
            ) : route === "/channel-messages" ? (
              <ChannelMessagesClient />
            ) : route === "/posts" ? (
              <PostsClient />
            ) : route === "/agency/customers" ? (
              <AgencyCustomersClient />
            ) : route === "/agency/billing" ? (
              <AgencyBillingClient />
            ) : route === "/agency/invitations" ? (
              <AgencyInvitationClient />
            ) : route === "/calendar" ? (
              <CalendarClient />
            ) : route === "/automations/new" ? (
              <FlowBuilder />
            ) : route.startsWith("/automations/") ? (
              <FlowBuilder automationId={route.slice("/automations/".length)} />
            ) : route === "/analytics" ? (
              <AnalyticsClient />
            ) : (
              <DashboardClient />
            )}
          </AppShell>
        )}
      </NuqsTestingAdapter>
    </DesignSystemProvider>
  );
}
const root = createRoot(document.getElementById("root")!);
if (location.pathname === "/__brand-entry") {
  import("../../../api/src/brand-welcome").then(({ welcomePage }) =>
    Object.assign(window, { welcomePage })
  );
} else {
  root.render(<App />);
}
const frame = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
async function settled(title: string) {
  const start = performance.now();
  let stable = 0;
  while (performance.now() - start < 15_000) {
    await frame();
    const ready =
      document.querySelector("h1")?.textContent === title &&
      pending === 0 &&
      !document.querySelector('[role="alert"]');
    stable = ready ? stable + 1 : 0;
    if (stable >= 4) {
      return;
    }
  }
  throw new Error(
    `Timed out waiting for ${title}: ${document.body.innerText.slice(-800)}`
  );
}
Object.assign(window, {
  runNavigationBenchmark: async (runs = 10) => {
    const results = [];
    for (let run = 0; run < runs; run++) {
      for (const [route, title, name] of [
        ["/", "Overview", "startup"],
        ["/posts", "Posts", "posts"],
        ["/calendar", "Calendar", "calendar"],
        ["/analytics", "Analytics", "analytics"],
        ["/", "Overview", "return"],
      ]) {
        const before = requests.length;
        const start = performance.now();
        navigate(route);
        if (name === "startup") {
          root.render(<App key={run + Date.now()} />);
        }
        await settled(title);
        results.push({
          run,
          name,
          ms: Math.round(performance.now() - start),
          requests: requests.length - before,
        });
      }
    }
    return results;
  },
});
