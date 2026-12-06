import { defineConfig } from "@playwright/test";
import { E2E_ORIGIN } from "./e2e/_origin";

// The partial edit dialog in a real browser, against the offline preview server that scripts/run-studio-e2e.sh starts for it:
//   scripts/run-studio-e2e.sh --config segmentedit --reuse-build --port auto segment-edit.spec.ts
// The port is IMGGEN2_E2E_PORT, read in e2e/_origin.ts, and the server's answers to the segments and edit routes are fixtures in the spec.
export default defineConfig({
  testDir: "./e2e",
  testMatch: "segment-edit.spec.ts",
  outputDir: "../output/playwright/segment-edit",
  workers: 1,
  retries: 0,
  timeout: 45_000,
  reporter: "list",
  use: {
    baseURL: E2E_ORIGIN,
    channel: "chrome",
    serviceWorkers: "block",
    viewport: { width: 1440, height: 1000 },
  },
});
