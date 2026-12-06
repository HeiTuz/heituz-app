import { defineConfig } from "@playwright/test";

// The retouch detection worker in a real browser. Run against an isolated server on port 34490 (not part of the studio bundle,
// whose offline preview server uses 34334): see the header of e2e/retouch-worker.spec.ts.
export default defineConfig({
  testDir: "./e2e",
  testMatch: ["retouch-worker.spec.ts"],
  outputDir: "/tmp/imggen2-retouch-worker-pw",
  workers: 1,
  retries: 0,
  reporter: "list",
  use: { baseURL: "http://127.0.0.1:34490", channel: "chrome", serviceWorkers: "block" },
});
