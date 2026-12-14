import { initializeSentry } from "@delulu/observability/client";

import { privatePage } from "./features/analytics/private-page";

if (typeof window !== "undefined" && !privatePage(window.location.pathname)) {
  initializeSentry();
}
