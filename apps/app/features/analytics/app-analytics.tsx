"use client";
import { AnalyticsProvider } from "@delulu/analytics";
import { usePathname } from "next/navigation";
import Script from "next/script";
import type { ReactNode } from "react";
import { privatePage } from "./private-page";
import { UserJot } from "./userjot";

export function AppAnalytics({ children }: { readonly children: ReactNode }) {
  const pathname = usePathname();
  if (privatePage(pathname)) {
    return children;
  }
  return (
    <>
      <AnalyticsProvider platform="app">{children}</AnalyticsProvider>
      <UserJot />
      {process.env.NEXT_PUBLIC_AFFONSO_PROGRAM_ID && (
        <Script
          data-affonso={process.env.NEXT_PUBLIC_AFFONSO_PROGRAM_ID}
          data-cookie_duration="90"
          src="https://affonso.io/js/pixel.min.js"
          strategy="afterInteractive"
        />
      )}
    </>
  );
}
