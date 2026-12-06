import { cp, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { join, resolve } from "node:path";
import { listSpecs } from "./lib/studioSpecList.mjs";

const base = process.argv[2] ?? "http://127.0.0.1:34618";
const out = resolve(process.argv[3] ?? "output/retouch-studio");
const repo = process.cwd();
await mkdir(out, { recursive: true });
const originalConfig = await readFile(join(repo, "ui/playwright.studio.config.ts"), "utf8");
// The specs and the config take their origin from IMGGEN2_E2E_PORT (ui/e2e/_origin.ts), so the port is handed over in the environment instead of
// rewritten into the files; the spec list is the same expansion scripts/run-studio-e2e.sh uses (testMatch has comments and globs).
const { specs } = listSpecs(join(repo, "ui/playwright.studio.config.ts"), join(repo, "ui/e2e"));
const results = [];
for (const spec of specs) {
  if (process.argv[4] && !process.argv[4].split(",").includes(spec)) continue;
  const server = spawn(process.execPath, [join(repo, "scripts/retouch-preview.mjs"), new URL(base).port], { cwd: repo, env: process.env, stdio: ["ignore", "pipe", "pipe"] });
  const serverExit = once(server, "exit");
  try {
    await new Promise((ready, reject) => {
      const timeout = setTimeout(() => reject(new Error("fixture startup timeout")), 15000);
      server.once("exit", () => { clearTimeout(timeout); reject(new Error("fixture exited before ready")); });
      server.stdout.on("data", (chunk) => { if (String(chunk).includes("HeiTuz server running")) { clearTimeout(timeout); ready(); } });
      server.stderr.on("data", (chunk) => process.stderr.write(chunk));
    });
    const health = await (await fetch(`${base}/api/health`)).json();
    if (!health.offlinePreview || health.app !== "imggen2" || !/^\/(?:private\/)?tmp\/imggen2-electron-restart-[^/]+\/app$/.test(health.root)) throw new Error("isolated retouch fixture required");
    if (await readFile(join(health.root, ".restart-fixture-owned"), "utf8") !== "temporary-offline-test\n") throw new Error("fixture ownership required");
    const root = health.root;
    await cp(join(repo, "ui/e2e"), join(root, "ui/e2e"), { recursive: true });
    for (const path of ["ui/node_modules", "ui/src", "tests"]) await symlink(join(repo, path), join(root, path));
    const config = originalConfig.replace('outputDir: "../output/playwright/studio-tests"', `outputDir: ${JSON.stringify(join(out, spec))}`);
    await writeFile(join(root, "ui/playwright.studio.config.ts"), config);
    const child = spawn(process.execPath, [join(repo, "ui/node_modules/@playwright/test/cli.js"), "test", spec, "-c", join(root, "ui/playwright.studio.config.ts")], { cwd: join(root, "ui"), stdio: "inherit", env: { ...process.env, IMGGEN2_E2E_PORT: new URL(base).port } });
    const [code] = await once(child, "exit");
    results.push({ spec, code });
    await writeFile(join(out, "results.json"), JSON.stringify(results, null, 2));
  } finally { server.kill("SIGTERM"); await serverExit; }
}
if (results.some((result) => result.code !== 0)) process.exitCode = 1;
