import { defineConfig } from "vitest/config";

export default defineConfig({
  // The worker and provider packages can resolve separate Axios copies.
  resolve: { dedupe: ["axios"] },
  test: {
    setupFiles: ["./integration-http.ts"],
    environment: "node",
    include: ["**/*.integration.test.ts"],
    testTimeout: 30_000,
  },
});
