import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";
import { appOrigin } from "./settings.ts";

export default defineConfig({
  testDir: "./tests",
  testMatch: "**/*.browser.ts",
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  workers: 3,
  timeout: 40_000,
  expect: { timeout: 10_000 },
  outputDir: "../../.cache/browser-results",
  reporter: [
    ["list"],
    ["html", { outputFolder: "../../.cache/browser-report", open: "never" }],
  ],
  use: {
    baseURL: appOrigin,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "desktop",
      testIgnore: "**/mobile.browser.ts",
      use: {
        ...devices["Desktop Chrome"],
        permissions: ["clipboard-read", "clipboard-write"],
      },
    },
    {
      name: "mobile-dark",
      testMatch: "**/mobile.browser.ts",
      use: {
        ...devices["Pixel 7"],
        colorScheme: "dark",
        reducedMotion: "reduce",
      },
    },
  ],
  webServer: {
    command: "node testing/browser/serve.ts",
    cwd: fileURLToPath(new URL("../..", import.meta.url)),
    url: appOrigin,
    reuseExistingServer: false,
    timeout: 45_000,
  },
});
