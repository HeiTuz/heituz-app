#!/usr/bin/env node
// Cross-platform test runner. Avoids shell glob expansion differences
// between bash (linux/macos), pwsh (windows), and cmd.
import { readdirSync } from "node:fs";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildArtifactsMessage } from "./lib/testBuildCheck.mjs";

// A fresh checkout or worktree has no build outputs, and the tests that need them fail without saying so: stop here and say what to build.
const notBuilt = buildArtifactsMessage(fileURLToPath(new URL("..", import.meta.url)));
if (notBuilt) {
  console.error(notBuilt);
  process.exit(1);
}

const testDir = "tests";
const files = readdirSync(testDir)
  .filter((f) => /\.test\.[cm]?[jt]s$/.test(f))
  .map((f) => join(testDir, f))
  .sort();

if (files.length === 0) {
  console.error(`No test files found in ${testDir}/`);
  process.exit(1);
}

const child = spawn(process.execPath, ["--experimental-test-module-mocks", "--import", "tsx", "--test", ...files], {
  stdio: "inherit",
  // The CLI must never fall back to localhost:47333, the installed app's real server, when a test's stand-in is slow.
  env: { ...process.env, IMGGEN2_NO_DEFAULT_SERVER: "1" },
});
child.on("exit", (code) => process.exit(code ?? 1));
