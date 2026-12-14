import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import RootLayout from "@/app/layout";

const path = vi.hoisted(() => vi.fn());
const sentry = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ usePathname: path }));
vi.mock("@delulu/observability/client", () => ({ initializeSentry: sentry }));
vi.mock("@delulu/design-system/lib/fonts", () => ({ fonts: "" }));
vi.mock("@delulu/auth/provider", () => ({
  AuthProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@delulu/design-system", () => ({
  DesignSystemProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("nuqs/adapters/next/app", () => ({
  NuqsAdapter: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@delulu/analytics", () => ({
  AnalyticsProvider: ({ children }: { children: ReactNode }) => (
    <div data-tracking="analytics">{children}</div>
  ),
}));
vi.mock("@/features/analytics/userjot", () => ({
  UserJot: () => <span data-tracking="feedback" />,
}));
vi.mock("next/script", () => ({
  default: ({ src }: { src: string }) => <script src={src} />,
}));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
  vi.clearAllMocks();
  window.history.replaceState(null, "", "/");
});
it.each([
  "/share/private",
  "/b/studio/review/id/sign-in",
  "/b/studio/sign-up",
  "/b/studio",
  "/posts",
])("limits optional scripts for direct visits to %s", async (route) => {
  path.mockReturnValue(route);
  window.history.replaceState(null, "", route);
  vi.stubEnv("NEXT_PUBLIC_AFFONSO_PROGRAM_ID", "test");
  const html = renderToStaticMarkup(
    <RootLayout>
      <p>Page content</p>
    </RootLayout>
  );
  expect(html).toContain("Page content");
  await import("../sentry.client.config");
  const track = route === "/posts";
  expect(html.includes("affonso.io")).toBe(track);
  expect(html.includes('data-tracking="analytics"')).toBe(track);
  expect(html.includes('data-tracking="feedback"')).toBe(track);
  expect(sentry).toHaveBeenCalledTimes(track ? 1 : 0);
});
