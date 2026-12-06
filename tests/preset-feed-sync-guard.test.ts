import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { exportThreadsFeed } from "../lib/presetFeed/exportThreads.js";
import { FEED_EXCLUSIONS } from "../lib/presetFeed/exclusions.js";
import { writeRun, type RunSpec } from "./_presetFeedFixture.js";

// The upload guard of scripts/presets/sync-vm-feed.sh: nothing here talks to the real host. The live feed is a 127.0.0.1 server,
// and ssh/scp are stand-ins on PATH that only record that they were called. Children run async: the stand-in server lives in this
// process, so a blocking spawn would starve it.
const repo = join(import.meta.dirname, "..");
const guard = join(repo, "scripts", "presets", "feed-count-guard.mjs");
const sync = join(repo, "scripts", "presets", "sync-vm-feed.sh");

/** Presets carry framing and people, as exported presets do. */
function feedJson(count: number): string {
  return JSON.stringify({ presets: Array.from({ length: count }, (_, n) => ({ id: `p${n}`, framing: "upper", people: 1 })) });
}

async function serve(status: number, body: string): Promise<{ server: Server; url: string }> {
  const server = createServer((request, response) => {
    if (request.method !== "GET") { response.writeHead(405).end(); return; }
    response.writeHead(status, { "content-type": "application/json" }).end(body);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/preset-feed/feed.json` };
}

/** A port nothing listens on: bind one, then close it. */
async function closedUrl(): Promise<string> {
  const { server, url } = await serve(200, "{}");
  await new Promise<void>((done) => server.close(() => done()));
  return url;
}

function run(command: string, args: string[], env: Record<string, string>, cwd?: string): Promise<{ status: number | null; stderr: string }> {
  return new Promise((done, fail) => {
    const child = spawn(command, args, { env, cwd, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
    child.on("error", fail);
    child.on("close", (status) => done({ status, stderr }));
  });
}

function runGuard(dir: string, args: string[], env: Record<string, string> = {}) {
  return run(process.execPath, [guard, ...args], { PATH: process.env.PATH ?? "", ...env }, dir);
}

function scratch(localCount: number): string {
  const dir = mkdtempSync(join(tmpdir(), "feed-guard-"));
  writeFileSync(join(dir, "feed.json"), feedJson(localCount));
  return dir;
}

test("the guard lets an upload through only when the local feed has at least as many presets as the live one", async () => {
  const { server, url } = await serve(200, feedJson(148));
  const dir = scratch(148);
  try {
    assert.equal((await runGuard(dir, ["--feed", join(dir, "feed.json"), "--live-url", url])).status, 0, "equal count");
    writeFileSync(join(dir, "feed.json"), feedJson(149));
    assert.equal((await runGuard(dir, ["--feed", join(dir, "feed.json")], { IMGGEN2_PRESET_FEED_LIVE_URL: url })).status, 0, "one more, address from the env");
    writeFileSync(join(dir, "feed.json"), feedJson(1));
    const fewer = await runGuard(dir, ["--feed", join(dir, "feed.json"), "--live-url", url]);
    assert.equal(fewer.status, 4);
    assert.match(fewer.stderr, /local feed has 1 presets, fewer than the live 148.*Upload stopped/);
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("no baseline means no upload: a failed GET without --min-count stops with exit 3, --min-count replaces the GET", async () => {
  const dir = scratch(10);
  const down = await closedUrl();
  const { server, url: broken } = await serve(500, "oops");
  const { server: junk, url: notFeed } = await serve(200, "{\"items\":[]}");
  try {
    for (const url of [down, broken, notFeed]) {
      const result = await runGuard(dir, ["--feed", join(dir, "feed.json"), "--live-url", url]);
      assert.equal(result.status, 3, url);
      assert.match(result.stderr, /live preset count unknown.*Upload stopped/);
    }
    assert.equal((await runGuard(dir, ["--feed", join(dir, "feed.json"), "--live-url", down, "--min-count", "10"])).status, 0);
    assert.equal((await runGuard(dir, ["--feed", join(dir, "feed.json"), "--live-url", down, "--min-count", "11"])).status, 4);
    assert.equal((await runGuard(dir, ["--feed", join(dir, "feed.json"), "--min-count", "ten"])).status, 2);
    assert.equal((await runGuard(dir, ["--feed", join(dir, "missing.json"), "--min-count", "1"])).status, 5);
  } finally {
    server.close();
    junk.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

interface SyncOptions {
  /** feed.json text the stand-in exporter writes (default: `count` tagged presets). */
  readonly feedText?: string;
  /** What the stand-in exporter prints on stdout (the export summary the health check reads). */
  readonly summary?: unknown;
  /** Raw stdout text instead of `summary` (for a summary that is not JSON). */
  readonly summaryText?: string;
  /** The stand-in exporter writes feed.json and the summary, then exits with this code. */
  readonly exportExit?: number;
  /** Run with `--base-feed`, which skips the health check. */
  readonly baseFeed?: boolean;
}

/** A sync run with a stand-in exporter (writes `count` presets) and stand-in ssh/scp that only leave a mark. */
async function runSync(count: number, extra: string[], env: Record<string, string>, options: SyncOptions = {}) {
  const dir = mkdtempSync(join(tmpdir(), "feed-sync-"));
  const bin = join(dir, "bin");
  const feed = join(dir, "feed");
  const calls = join(dir, "calls.log");
  spawnSync("mkdir", ["-p", bin, join(feed, "thumbs")]);
  writeFileSync(join(dir, "stub-feed.json"), options.feedText ?? feedJson(count));
  writeFileSync(join(dir, "stub-summary.json"), options.summaryText ?? (options.summary === undefined ? "" : JSON.stringify(options.summary)));
  const fakeNode = join(bin, "node-stub");
  writeFileSync(fakeNode, `#!/bin/bash\nif [[ "$1" == *export-threads-feed.mjs ]]; then echo export >> "${calls}"; cat "${dir}/stub-feed.json" > "${feed}/feed.json"; cat "${dir}/stub-summary.json"; exit ${options.exportExit ?? 0}; fi\nexec "${process.execPath}" "$@"\n`);
  for (const tool of ["ssh", "scp"]) writeFileSync(join(bin, tool), `#!/bin/bash\necho ${tool} >> "${calls}"\ncat > /dev/null\n`);
  for (const file of [fakeNode, join(bin, "ssh"), join(bin, "scp")]) chmodSync(file, 0o755);
  const head = options.baseFeed ? ["--base-feed"] : [];
  const result = await run("bash", [sync, ...head, join(dir, "src"), feed, fakeNode, ...extra], { PATH: `${bin}:${process.env.PATH ?? ""}`, ...env });
  const log = existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : [];
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  return { status: result.status, stderr: result.stderr, log };
}

test("sync-vm-feed.sh runs the guard before the first ssh and never reaches ssh when it fails", async () => {
  const { server, url } = await serve(200, feedJson(148));
  const down = await closedUrl();
  try {
    const fewer = await runSync(147, [], { IMGGEN2_PRESET_FEED_LIVE_URL: url });
    assert.equal(fewer.status, 4);
    assert.deepEqual(fewer.log, ["export"], "no ssh or scp after a refused count");
    const unknown = await runSync(148, [], { IMGGEN2_PRESET_FEED_LIVE_URL: down });
    assert.equal(unknown.status, 3);
    assert.deepEqual(unknown.log, ["export"]);
    const ok = await runSync(148, [], { IMGGEN2_PRESET_FEED_LIVE_URL: url });
    assert.equal(ok.status, 0, ok.stderr);
    assert.deepEqual(ok.log, ["export", "ssh", "ssh", "scp", "ssh"], "the stand-in upload runs once the count holds");
    const byArg = await runSync(148, ["--min-count", "149"], { IMGGEN2_PRESET_FEED_LIVE_URL: url });
    assert.equal(byArg.status, 4, "--min-count is the baseline when given");
    assert.deepEqual(byArg.log, ["export"]);
  } finally {
    server.close();
  }
});

test("--local-only still stops after the export: no guard, no GET, no ssh", async () => {
  const down = await closedUrl();
  const local = await runSync(1, ["--local-only"], { IMGGEN2_PRESET_FEED_LIVE_URL: down });
  assert.equal(local.status, 0, local.stderr);
  assert.deepEqual(local.log, ["export"]);
  assert.doesNotMatch(local.stderr, /feed-count-guard/);
});

test("--local-only does not even GET the live feed, and a drop is refused before ssh without --local-only", async () => {
  let requests = 0;
  const server = createServer((_request, response) => { requests += 1; response.writeHead(200, { "content-type": "application/json" }).end(feedJson(161)); });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/preset-feed/feed.json`;
  try {
    const local = await runSync(160, ["--local-only"], { IMGGEN2_PRESET_FEED_LIVE_URL: url });
    assert.equal(local.status, 0, local.stderr);
    assert.equal(requests, 0, "no request to the live feed");
    const refused = await runSync(160, [], { IMGGEN2_PRESET_FEED_LIVE_URL: url });
    assert.equal(refused.status, 4);
    assert.match(refused.stderr, /local feed has 160 presets, fewer than the live 161.*Upload stopped/);
    assert.deepEqual(refused.log, ["export"], "stopped before the first ssh");
    assert.equal(requests, 1, "exactly one GET");
    const kept = await runSync(161, [], { IMGGEN2_PRESET_FEED_LIVE_URL: url });
    assert.equal(kept.status, 0, kept.stderr);
  } finally {
    server.close();
  }
});

const UPLOAD = ["export", "ssh", "ssh", "scp", "ssh"];

test("S3: a baseline of 0 stops the upload (exit 3): an empty live feed or --min-count 0, with an empty or a full local feed", async () => {
  const dir = scratch(0);
  const empty = await serve(200, feedJson(0));
  try {
    for (const local of [0, 5]) {
      writeFileSync(join(dir, "feed.json"), feedJson(local));
      const live = await runGuard(dir, ["--feed", join(dir, "feed.json"), "--live-url", empty.url]);
      assert.equal(live.status, 3, `live 0, local ${local}`);
      assert.match(live.stderr, /baseline is 0.*Upload stopped/);
      const arg = await runGuard(dir, ["--feed", join(dir, "feed.json"), "--min-count", "0"]);
      assert.equal(arg.status, 3, `--min-count 0, local ${local}`);
    }
    assert.equal((await runGuard(dir, ["--feed", join(dir, "feed.json"), "--min-count", "1"])).status, 0, "a positive baseline still passes");
    const viaSync = await runSync(5, [], { IMGGEN2_PRESET_FEED_LIVE_URL: empty.url });
    assert.equal(viaSync.status, 3);
    assert.deepEqual(viaSync.log, ["export"], "no ssh or scp");
    const viaMin = await runSync(5, ["--min-count", "0"], {});
    assert.equal(viaMin.status, 3);
    assert.deepEqual(viaMin.log, ["export"]);
  } finally {
    empty.server.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("S4: an empty live address counts as not given (the default hosted address is asked), and an empty --min-count is a usage error", async () => {
  const dir = scratch(3);
  // A stand-in fetch that records the address it was asked for and answers with 3 presets, so nothing leaves this machine.
  const stub = join(dir, "fetch-stub.mjs");
  writeFileSync(stub, 'globalThis.fetch = async (url) => { console.error("ASKED " + url); return new Response(JSON.stringify({ presets: [{}, {}, {}] })); };\n');
  const defaultUrl = "https://heituz-feed.203.0.113.10.sslip.io/preset-feed/feed.json";
  const guardWithStub = (args: string[], env: Record<string, string>) => run(process.execPath, ["--import", stub, guard, "--feed", join(dir, "feed.json"), ...args], { PATH: process.env.PATH ?? "", ...env }, dir);
  try {
    for (const env of [{ IMGGEN2_PRESET_FEED_LIVE_URL: "" }, { IMGGEN2_PRESET_FEED_LIVE_URL: "   " }, {}]) {
      const result = await guardWithStub([], env);
      assert.equal(result.status, 0, result.stderr);
      assert.ok(result.stderr.includes(`ASKED ${defaultUrl}`), JSON.stringify(env));
    }
    const emptyFlag = await guardWithStub(["--live-url", ""], { IMGGEN2_PRESET_FEED_LIVE_URL: "" });
    assert.ok(emptyFlag.stderr.includes(`ASKED ${defaultUrl}`), "--live-url '' is not given either");
    const given = await guardWithStub([], { IMGGEN2_PRESET_FEED_LIVE_URL: "http://127.0.0.1:9/other.json" });
    assert.ok(given.stderr.includes("ASKED http://127.0.0.1:9/other.json"), "a real value is still used");

    const emptyMin = await runGuard(dir, ["--feed", join(dir, "feed.json"), "--min-count", ""]);
    assert.equal(emptyMin.status, 2);
    const viaSync = await runSync(3, ["--min-count", ""], {});
    assert.equal(viaSync.status, 2, viaSync.stderr);
    assert.match(viaSync.stderr, /--min-count must be a whole number/);
    assert.deepEqual(viaSync.log, [], "usage error before the export");
    const missing = await runSync(3, ["--min-count"], {});
    assert.equal(missing.status, 2);
    assert.deepEqual(missing.log, []);
    const words = await runSync(3, ["--min-count", "ten"], {});
    assert.equal(words.status, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("S1: a preset without framing or people stops everything with exit 6 (nothing uploaded), even with --min-count", async () => {
  const untaggedPeople = JSON.stringify({ presets: [{ id: "a", framing: "upper", people: 1 }, { id: "b", framing: "upper", people: null }] });
  const untaggedFraming = JSON.stringify({ presets: [{ id: "a", framing: null, people: 1 }] });
  for (const feedText of [untaggedPeople, untaggedFraming]) {
    const result = await runSync(2, ["--min-count", "1"], {}, { feedText });
    assert.equal(result.status, 6, result.stderr);
    assert.match(result.stderr, /feed-health-check: \d preset\(s\) without framing\/people.*Upload stopped/);
    assert.deepEqual(result.log, ["export"], "no ssh or scp");
  }
  const local = await runSync(2, ["--local-only"], {}, { feedText: untaggedPeople });
  assert.equal(local.status, 6, "--local-only reports it too");
});

test("S1: a published run left out is exit 7 after the upload (the upload is not blocked), and with --local-only; the guard still comes first", async () => {
  const summary = { included: [], excluded: [{ id: "2026-11-30-morning", reason: "prompt_ambiguous", detail: "multi_variant_prompt" }, { id: "x", reason: "held" }] };
  const { server, url } = await serve(200, feedJson(148));
  try {
    const ok = await runSync(148, [], { IMGGEN2_PRESET_FEED_LIVE_URL: url }, { summary });
    assert.equal(ok.status, 7, ok.stderr);
    assert.deepEqual(ok.log, UPLOAD, "uploaded first, then exit 7");
    assert.match(ok.stderr, /feed-health-check: 1 published run\(s\) left out.*2026-11-30-morning prompt_ambiguous/);
    assert.doesNotMatch(ok.stderr, /x held/, "a held run is not reported");
    const local = await runSync(148, ["--local-only"], {}, { summary });
    assert.equal(local.status, 7);
    assert.deepEqual(local.log, ["export"]);
    const fewer = await runSync(147, [], { IMGGEN2_PRESET_FEED_LIVE_URL: url }, { summary });
    assert.equal(fewer.status, 4, "the count guard stops the upload before exit 7 is reached");
    assert.deepEqual(fewer.log, ["export"]);
    const clean = await runSync(148, [], { IMGGEN2_PRESET_FEED_LIVE_URL: url }, { summary: { included: [], excluded: [{ id: "x", reason: "held" }] } });
    assert.equal(clean.status, 0);
    assert.deepEqual(clean.log, UPLOAD);
    const baseFeed = await runSync(148, [], { IMGGEN2_PRESET_FEED_LIVE_URL: url }, { baseFeed: true, summary, feedText: JSON.stringify({ presets: Array.from({ length: 148 }, (_, n) => ({ id: `p${n}` })) }) });
    assert.equal(baseFeed.status, 0, "--base-feed skips the health check");
    assert.deepEqual(baseFeed.log, UPLOAD);
  } finally {
    server.close();
  }
});

test("R2-S1: runs on the exclusion list are not counted as left out; any other published run that is left out is still exit 7", async () => {
  // The real export, default exclusion list: the three listed runs have normal data here, so only the list keeps them out.
  const listed = ["2026-10-06-lunch", "2026-11-30-morning", "2026-11-12-ivory-ccd"];
  const root = mkdtempSync(join(tmpdir(), "feed-health-"));
  const health = (summaryPath: string, feedPath: string) => run(process.execPath, [join(repo, "scripts", "presets", "feed-health-check.mjs"), "--feed", feedPath, "--summary", summaryPath], { PATH: process.env.PATH ?? "" });
  try {
    const specs: RunSpec[] = [{ id: "2026-10-13-lunch", writtenAt: "2026-10-13T03:30:00+00:00", framing: "upper", people: 1 }, ...listed.map((id) => ({ id, writtenAt: "2026-11-01T03:30:00+00:00", framing: "upper", people: 1 }))];
    const source = join(root, "src");
    for (const spec of [...specs, { id: "2026-12-20-lunch", writtenAt: "2026-12-20T03:30:00+00:00", framing: "upper", people: 1, modelLabels: [""] }]) await writeRun(source, spec);
    const out = join(root, "out");
    const summary = await exportThreadsFeed({ sourceDir: source, outDir: out });
    assert.deepEqual(summary.included, ["2026-10-13-lunch"]);
    const byId = Object.fromEntries(summary.excluded.map((entry) => [entry.id, entry.reason]));
    for (const id of listed) assert.equal(byId[id], "excluded_by_list", `${id} is on FEED_EXCLUSIONS`);
    assert.ok(listed.every((id) => FEED_EXCLUSIONS.some((entry) => entry.id === id)));
    assert.equal(byId["2026-12-20-lunch"], "model_label_missing", "an unlisted published run is left out for its own reason");
    const summaryPath = join(root, "summary.json");
    writeFileSync(summaryPath, JSON.stringify(summary));
    const withUnlisted = await health(summaryPath, join(out, "feed.json"));
    assert.equal(withUnlisted.status, 7, withUnlisted.stderr);
    assert.match(withUnlisted.stderr, /1 published run\(s\) left out.*2026-12-20-lunch model_label_missing/);
    for (const id of listed) assert.doesNotMatch(withUnlisted.stderr, new RegExp(id), `${id} is not reported`);
    const onlyListed = { ...summary, excluded: summary.excluded.filter((entry) => entry.id !== "2026-12-20-lunch") };
    writeFileSync(summaryPath, JSON.stringify(onlyListed));
    const clean = await health(summaryPath, join(out, "feed.json"));
    assert.equal(clean.status, 0, clean.stderr);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("R2-S2 A3a: an unreadable summary (health exit 5) stops before the guard and the upload, even with a readable feed and --min-count", async () => {
  const result = await runSync(3, ["--min-count", "1"], {}, { summaryText: "this is not json" });
  assert.equal(result.status, 5, result.stderr);
  assert.match(result.stderr, /feed-health-check: cannot read/);
  assert.deepEqual(result.log, ["export"], "no ssh or scp");
  const local = await runSync(3, ["--local-only"], {}, { summaryText: "this is not json" });
  assert.equal(local.status, 5, "--local-only reports it too");
  assert.deepEqual(local.log, ["export"]);
});

test("R2-S2 A3b: an exporter that fails stops the sync even though tee succeeds (pipefail), nothing is uploaded", async () => {
  // The stand-in writes a good feed and a clean summary first, so only the exporter's exit code can stop the script.
  const result = await runSync(3, ["--min-count", "1"], {}, { exportExit: 9 });
  assert.equal(result.status, 9, result.stderr);
  assert.deepEqual(result.log, ["export"], "no ssh or scp");
  const local = await runSync(3, ["--local-only"], {}, { exportExit: 9 });
  assert.equal(local.status, 9);
  assert.deepEqual(local.log, ["export"]);
});
