import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  testMatch: "segments-panel.spec.ts",
  outputDir: "../output/playwright/segments",
  workers: 1,
  retries: 0,
  timeout: 30_000,
  reporter: "list",
  use: {
    baseURL: "http://127.0.0.1:34689",
    channel: "chrome",
    serviceWorkers: "block",
    viewport: { width: 1440, height: 1000 },
  },
  webServer: {
    cwd: "..",
    command: "scripts/isolated.sh node scripts/retouch-preview.mjs 34689",
    url: "http://127.0.0.1:34689/api/health",
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
