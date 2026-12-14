import { AuthProvider } from "@delulu/auth/provider";
import { AppAnalytics } from "@/features/analytics/app-analytics";
import "@/app/styles.css";
import { DesignSystemProvider } from "@delulu/design-system";
import { fonts } from "@delulu/design-system/lib/fonts";
import { NuqsAdapter } from "nuqs/adapters/next/app";
import type { ReactNode } from "react";

interface RootLayoutProperties {
  readonly children: ReactNode;
}

const RootLayout = ({ children }: RootLayoutProperties) => (
  <html className={fonts} lang="en" suppressHydrationWarning>
    <body data-density="compact" data-texture="dither">
      <DesignSystemProvider>
        <AuthProvider
          privacyUrl="https://delulu.social/legal/privacy-policy"
          termsUrl="https://delulu.social/legal/terms-of-service"
        >
          <AppAnalytics>
            <NuqsAdapter>{children}</NuqsAdapter>
          </AppAnalytics>
        </AuthProvider>
      </DesignSystemProvider>
    </body>
  </html>
);

export default RootLayout;
