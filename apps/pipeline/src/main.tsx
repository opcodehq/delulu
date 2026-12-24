import { DesignSystemProvider } from "@delulu/design-system";
import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app.tsx";
import { ClerkProvider } from "./lib/clerk.ts";
import { clerkKey } from "./lib/config.ts";
import { queryClient } from "./lib/queries.ts";
import "./styles.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <DesignSystemProvider defaultTheme="system" storageKey="pipeline-theme">
      <ClerkProvider afterSignOutUrl="/" publishableKey={clerkKey}>
        <QueryClientProvider client={queryClient}>
          <App />
        </QueryClientProvider>
      </ClerkProvider>
    </DesignSystemProvider>
  </StrictMode>
);
