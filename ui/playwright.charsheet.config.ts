import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  testMatch: "character-sheet.spec.ts",
  outputDir: "../output/playwright/charsheet",
  workers: 1,
  retries: 0,
  timeout: 30_000,
  reporter: "list",
  use: {
    baseURL: "http://127.0.0.1:34691",
    channel: "chrome",
    serviceWorkers: "block",
    viewport: { width: 1440, height: 1000 },
    screenshot: "only-on-failure",
  },
  webServer: {
    cwd: "..",
    command: "scripts/isolated.sh node scripts/retouch-preview.mjs 34691",
    url: "http://127.0.0.1:34691/api/health",
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
