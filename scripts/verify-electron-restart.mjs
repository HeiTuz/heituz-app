import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, writeFile, symlink, realpath, rm } from "node:fs/promises";
import { join, dirname, resolve, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import sharp from "sharp";

const source = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const kieBackgroundOnly = process.argv.includes("--kie-background");
const kieRecoveryOnly = process.argv.includes("--kie-recovery");
const kieOptionsOnly = process.argv.includes("--kie-options");
const output = join(source, "output", kieBackgroundOnly ? "kie-background-electron" : kieRecoveryOnly ? "kie-recovery-electron" : kieOptionsOnly ? "kie-options-electron" : "electron-restart");
const reopenOnly = process.argv.includes("--reopen-only");
const previous = !kieBackgroundOnly && !kieRecoveryOnly && !kieOptionsOnly && (process.argv.includes("--reuse-fixture") || reopenOnly)
  ? JSON.parse(await readFile(join(output, "staging-root.json"), "utf8")) : null;
const owned = previous?.owned ?? await mkdtemp("/tmp/imggen2-electron-restart-");
assert.ok(owned.startsWith("/tmp/imggen2-electron-restart-"));
const root = join(owned, "app");
const tools = resolve(source, "..", "imggen2-baseline-tools");
const node = "/opt/homebrew/bin/node";
await mkdir(output, { recursive: true });
await writeFile(join(output, "staging-root.json"), JSON.stringify({ root, source, owned }, null, 2));

async function copyCode(directory, extensions) {
  await cp(join(source, directory), join(root, directory), { recursive: true,
    filter: path => !path.includes("/node_modules") && !path.includes("/dist/")
      && (extname(path) === "" || extensions.includes(extname(path))) });
}

async function prepare() {
  await mkdir(root, { recursive: true });
  for (const directory of ["lib", "routes", "bin", "types", "scripts/lib"]) {
    await copyCode(directory, [".ts", ".mts", ".js", ".mjs", ".json"]);
  }
  await copyCode("desktop", [".mjs", ".cjs", ".js", ".json", ".html", ".css", ".png", ".ico", ".svg"]);
  for (const directory of ["src", "public", "dev", "e2e"]) {
    await copyCode(`ui/${directory}`, [".ts", ".tsx", ".mts", ".mjs", ".js", ".json", ".css", ".png", ".svg", ".woff2", ".task", ".tflite", ".wasm"]);
  }
  for (const file of ["server.js", "config.js", "config.ts", "package.json", "ui/package.json", "ui/index.html", "ui/vite.config.ts",
    "ui/tsconfig.json", "ui/tsconfig.app.json", "ui/tsconfig.node.json", "ui/tsconfig.e2e.json", "scripts/start-offline-preview.sh"]) {
    await mkdir(dirname(join(root, file)), { recursive: true });
    await cp(join(source, file), join(root, file));
  }
  await mkdir(join(root, "assets"), { recursive: true });
  await cp(join(source, "assets/brand"), join(root, "assets/brand"), { recursive: true });
  for (const directory of ["node_modules", "ui/node_modules", "desktop/node_modules"]) {
    await symlink(await realpath(join(source, directory)), join(root, directory));
  }
  await symlink(tools, join(owned, "imggen2-baseline-tools"));
  await writeFile(join(root, ".restart-fixture-owned"), "temporary-offline-test\n");
  await writeFile(join(root, "ui/src/main.tsx"), (await readFile(join(root, "ui/src/main.tsx"), "utf8"))
    + '\nimport { useAppStore as restartFixtureStore } from "./store/useAppStore";\n(globalThis as any).__imggen2PreviewStore = restartFixtureStore;\n');
  // Mount the existing loopback + nonce protected stop route in this fixture only.
  const server = await readFile(join(root, "server.js"), "utf8");
  assert.ok(server.includes("const app = express();"));
  await writeFile(join(root, "server.js"), 'import { registerAdminRoutes as fixtureAdmin } from "./routes/admin.js";\n'
    + server.replace("const app = express();", "const app = express(); fixtureAdmin(app, ctx);"));
  if (kieRecoveryOnly) {
    await cp(join(source, "scripts/kie-recovery-electron-fixture.mjs"), join(root, "scripts/kie-recovery-electron-fixture.mjs"));
    const fixtureServer = await readFile(join(root, "server.js"), "utf8");
    await writeFile(join(root, "server.js"), 'import { installKieRecoveryFixture } from "./scripts/kie-recovery-electron-fixture.mjs";\nlet fixtureMount;\n'
      + fixtureServer.replace("const ctx = await createRuntimeContext(overrides);", "const ctx = await createRuntimeContext(overrides); fixtureMount = await installKieRecoveryFixture(ctx);")
        .replace("const app = express();", "const app = express(); app.use('/api/fixture', express.json()); fixtureMount?.(app);"));
  }
  const supervisorPath = join(root, "desktop/lib/server.mjs");
  const supervisor = await readFile(supervisorPath, "utf8");
  await writeFile(supervisorPath, supervisor.replace("await new Promise((resolve, reject) => {",
    'if (!graceful) throw new Error("Fixture refuses signal fallback");\n    await new Promise((resolve, reject) => {')
    .replace('if (!this.killTreeFn(child.pid)) { try { child.kill("SIGKILL"); } catch { /* best-effort */ } }', "return fail();"));
  await mkdir(join(root, ".offline-preview-data/generated"), { recursive: true });
  await sharp({ create: { width: 320, height: 240, channels: 3, background: "#2168b0" } })
    .png().toFile(join(root, ".offline-preview-data/generated/restart-source.png"));
}

function run(command, args, env, log, cwd) {
  return new Promise((resolveRun, reject) => {
    const stream = createWriteStream(join(output, log));
    const child = spawn(command, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.pipe(stream, { end: false }); child.stderr.pipe(stream, { end: false });
    // No timeout signal or kill: the development hook owns normal app.quit().
    child.once("error", reject);
    child.once("exit", (code, signal) => { stream.end(); resolveRun({ pid: child.pid, code, signal }); });
  });
}

async function checkPortFree() {
  try {
    await fetch("http://127.0.0.1:34333/api/health", { signal: AbortSignal.timeout(1500) });
    throw new Error("Development port is occupied; existing process preserved");
  } catch (error) {
    if (error?.cause?.code !== "ECONNREFUSED") throw error;
  }
}

async function runPhase(phase) {
  await checkPortFree();
  if (kieRecoveryOnly) await writeFile(join(root, ".kie-recovery-phase"), phase);
  const result = await run("/bin/sh", ["scripts/start-offline-preview.sh"], {
    PATH: "/opt/homebrew/bin:/usr/bin:/bin", IMGGEN2_PREVIEW_VERIFY_RESTART: phase,
  }, `${phase}-process.log`, root);
  await writeFile(join(output, `${phase}-exit.json`), JSON.stringify(result, null, 2));
  assert.equal(result.code, 0); assert.equal(result.signal, null);
  const fixtureOutput = join(root, "output/electron-restart");
  for (const file of phase.startsWith("kie-recovery-") ? [`${phase}.json`, `${phase}.png`, `${phase}-server.json`] : phase === "kie-background" ? [`${phase}.json`, `${phase}.png`, "kie-background-2k.png"] : phase === "kie-options" ? [`${phase}.json`, `${phase}.png`] : [`${phase}.json`, `${phase}.png`, "expected.json"]) {
    await cp(join(fixtureOutput, file), join(output, file));
  }
  const report = JSON.parse(await readFile(join(output, `${phase}.json`), "utf8"));
  assert.equal(report.ok, true);
  assert.equal(await realpath(report.userData), await realpath(join(root, ".offline-preview-desktop")));
  await checkPortFree();
  return { ...result, electronPid: report.pid, rendererPid: report.rendererPid, serverPid: report.serverPid };
}

await checkPortFree();
if (previous) {
  assert.equal(await readFile(join(root, ".restart-fixture-owned"), "utf8"), "temporary-offline-test\n");
  for (const file of ["desktop/lib/preview-restart-verification.mjs", "desktop/lib/preview-window-verification.mjs"]) {
    await cp(join(source, file), join(root, file));
  }
  if (!reopenOnly) {
    for (const directory of [".offline-preview-data", ".offline-preview-desktop", "output/electron-restart"]) {
      await rm(join(root, directory), { recursive: true, force: true });
    }
    await mkdir(join(root, ".offline-preview-data/generated"), { recursive: true });
    await sharp({ create: { width: 320, height: 240, channels: 3, background: "#2168b0" } })
      .png().toFile(join(root, ".offline-preview-data/generated/restart-source.png"));
  }
} else await prepare();
const build = previous ? { code: 0, reused: "fixture-build.log" } : await run(node,
  [join(tools, "node_modules/npm/bin/npm-cli.js"), "run", "ui:build"], {
    PATH: `${tools}/node_modules/.bin:/opt/homebrew/bin:/usr/bin:/bin`, VITE_IMGGEN2_API_TARGET: "http://127.0.0.1:34333",
  }, "fixture-build.log", root);
assert.equal(build.code, 0);
if (kieRecoveryOnly) {
  const seed = await runPhase("kie-recovery-seed");
  const reopen = await runPhase("kie-recovery-reopen");
  const recovered = JSON.parse(await readFile(join(output, "kie-recovery-reopen-server.json"), "utf8"));
  const preserved = await Promise.all(recovered.receipts.filter(r => r.savedFilename).map(async r => ({
    filename: r.savedFilename, bytes: await readFile(join(root, ".offline-preview-data/generated", r.savedFilename)) })));
  const again = await runPhase("kie-recovery-again");
  assert.equal(new Set([seed.serverPid, reopen.serverPid, again.serverPid]).size, 3);
  for (const item of preserved) assert.deepEqual(await readFile(join(root, ".offline-preview-data/generated", item.filename)), item.bytes);
  const log = await readFile(join(root, ".offline-preview-desktop/logs/server.log"), "utf8");
  assert.ok((log.match(/server exited code=0 signal=null/g) ?? []).length >= 3);
  assert.ok(!log.includes("falling back to signals"));
  const result = { ok: true, root, seed, reopen, again, normalQuit: true, realProviderRequests: 0,
    createTaskCalls: 0, restoredImages: preserved.length, bytesPreserved: true, osMouseClickVerified: false };
  await writeFile(join(output, "result.json"), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result)); process.exit(0);
}
if (kieOptionsOnly || kieBackgroundOnly) {
  const verification = await runPhase(kieBackgroundOnly ? "kie-background" : "kie-options");
  await writeFile(join(output, "result.json"), JSON.stringify({ ok: true, root, build, verification, generationRequests: 0, normalQuit: true }, null, 2));
  console.log(JSON.stringify({ ok: true, root, verification, generationRequests: 0 }));
  process.exit(0);
}
const seedReport = reopenOnly ? JSON.parse(await readFile(join(output, "seed.json"), "utf8")) : null;
const seed = reopenOnly ? { ...JSON.parse(await readFile(join(output, "seed-exit.json"), "utf8")),
  electronPid: seedReport.pid, rendererPid: seedReport.rendererPid, serverPid: seedReport.serverPid } : await runPhase("seed");
const reopen = await runPhase("reopen");
assert.notEqual(seed.electronPid, reopen.electronPid);
assert.notEqual(seed.serverPid, reopen.serverPid);
const serverLog = await readFile(join(root, ".offline-preview-desktop/logs/server.log"), "utf8");
await writeFile(join(output, "server-exits.log"), serverLog.split("\n").filter(line => line.includes("server exited") || line.includes("stop_requested")).join("\n"));
assert.ok((serverLog.match(/server exited code=0 signal=null/g) ?? []).length >= 2);
assert.ok(!serverLog.includes("falling back to signals"));
const postPaths = [...serverLog.matchAll(/method="POST" path="([^"]+)"/g)].map(match => match[1]);
assert.ok(postPaths.every(path => ["/api/sessions", "/api/admin/stop"].includes(path)));
const result = { ok: true, root, build, seed, reopen, normalQuit: true, generationRequests: 0,
  uiClickVerified: false, rendererBridge: "temporary staging build only", fixtureAdmin: "existing nonce protected route in staging only" };
await writeFile(join(output, "result.json"), JSON.stringify(result, null, 2));
console.log(JSON.stringify(result));
