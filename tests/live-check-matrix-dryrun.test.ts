import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { ACCOUNT_APPROVAL } from "../scripts/live-check/liveCalls.mjs";
import { fixtureFile } from "../scripts/live-check/matrixRequest.mjs";
import { STOP_MESSAGES } from "../scripts/live-check/matrixRun.mjs";
import { startFakeApp } from "./helpers/fakeAppServer.ts";

// One end-to-end pass through the real command line (run-live-calls.mjs) and the real matrix file, against a fake app server on loopback:
// P0 (guards and recorded rows), then group A until the first unknown row stops the run, then the two ways to go on. Nothing leaves this machine.
const work = mkdtempSync(path.join(tmpdir(), "live-matrix-dryrun-"));
after(() => rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
const script = fileURLToPath(new URL("../scripts/live-check/run-live-calls.mjs", import.meta.url));
const matrixPath = fileURLToPath(new URL("../scripts/live-check/matrix-20261014.json", import.meta.url));
const matrix = JSON.parse(readFileSync(matrixPath, "utf8"));
const jsonl = (file: string) => readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));

interface Cli { code: number | null; stdout: string; stderr: string; summary: any }
/** Async on purpose: the fake server lives in this process, so a blocking spawn would never be answered. */
const runCli = (args: string[]) => new Promise<Cli>((resolve, reject) => {
  const child = spawn(process.execPath, [script, ...args], { stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  child.on("error", reject);
  child.on("close", (code) => {
    const line = stdout.split("\n").find((entry) => entry.startsWith('{"group"'));
    resolve({ code, stdout, stderr, summary: line ? JSON.parse(line) : null });
  });
});

/** Tiny stand-ins under the real fixture names: the run only needs the files to exist and to be valid images for the rows it sends. */
async function stubFixtures(dir: string) {
  mkdirSync(dir, { recursive: true });
  const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 9, g: 99, b: 199 } } }).png().toBuffer();
  const names = new Set<string>(matrix.rows.filter((r: any) => r.group === "P0" || r.group === "A").flatMap((r: any) => r.fixtures).map(fixtureFile));
  for (const name of names) writeFileSync(path.join(dir, name), name.endsWith(".txt") ? "stub prompt" : png);
}

const sizes = (posts: { body: Record<string, any> }[]) => posts.map((call) => call.body.size ?? call.body.aspectRatio ?? call.body.duration);

describe("live matrix dry run, end to end", () => {
  let server: Awaited<ReturnType<typeof startFakeApp>>;
  let base: string[];
  const out = path.join(work, "out");
  const dir = path.join(out, "matrix-20261014");
  const ledger = path.join(dir, "ledger.jsonl");
  const live = (group: string, ...more: string[]) => runCli([...base, "--group", group, "--yes", "--approval", ACCOUNT_APPROVAL, ...more]);

  before(async () => {
    server = await startFakeApp({ brokenSize: "1024x1824" }); // A6: the answer never comes back clearly
    await stubFixtures(path.join(work, "fixtures"));
    base = ["--matrix", matrixPath, "--server", server.origin, "--out", out, "--fixtures", path.join(work, "fixtures")];
  });
  after(async () => { await server.close(); });

  it("sends nothing on a dry run or with a wrong approval phrase", async () => {
    const dry = await runCli([...base, "--group", "P0"]);
    assert.equal(dry.code, 0);
    assert.match(dry.stdout, /드라이런/);
    const wrong = await runCli([...base, "--group", "P0", "--yes", "--approval", "네", "--max-images", "94", "--max-videos", "1"]);
    assert.notEqual(wrong.code, 0);
    assert.match(wrong.stderr, /LIVE_CHECK_APPROVAL_REQUIRED/);
    assert.equal(server.calls.length, 0, "not even a health check");
  });

  it("P0: the six guards hold and cost nothing, the five recorded rows send nothing", async () => {
    const run = await live("P0", "--max-images", "94", "--max-videos", "1");
    assert.equal(run.code, 0, run.stdout + run.stderr);
    assert.deepEqual(run.summary.spent, { image: 0, video: 0 });
    assert.equal(run.summary.stopped, null);
    assert.equal(server.posts().length, 6);
    const results = jsonl(ledger).filter((e) => e.type === "row" && e.phase === "result");
    assert.deepEqual(results.map((e) => e.rowId), ["P0-1", "P0-2", "P0-3", "P0-4", "P0-5", "P0-6"]);
    for (const entry of results) assert.ok(entry.verdicts.includes("pass"), `${entry.rowId} ${entry.verdicts}`);
    assert.equal(jsonl(ledger).filter((e) => e.phase === "record").length, 5);
  });

  it("A: ratio rows pass with k measured at A5, then A6 comes back unknown and the run stops there", async () => {
    const run = await live("A", "--max-images", "94");
    assert.equal(run.code, 2, run.stdout + run.stderr);
    assert.equal(run.summary.stopped.reason, "unknown");
    assert.equal(run.summary.stopped.rowId, "A6");
    assert.ok(run.stdout.includes(STOP_MESSAGES.unknown));
    assert.deepEqual(sizes(server.posts().slice(6)), ["1536x1024", "1024x1536", "1360x1024", "1024x1360", "1824x1024", "1024x1824"], "one POST per row, nothing after A6");
    assert.deepEqual(run.summary.spent, { image: 6, video: 0 }, "the unknown row is paid for in the count");
    const verdicts = jsonl(path.join(dir, "verdicts.jsonl"));
    assert.deepEqual(verdicts.map((v) => v.rowId), ["A1", "A2", "A3", "A4", "A5"]);
    for (const v of verdicts) assert.ok(v.verdicts.includes("pass"), `${v.rowId} ${v.verdicts}`);
    assert.ok(Math.abs(verdicts[4].calibration.k / 1.225 - 1) < 0.01, "A5 fixed k_GPT near 1.225");
    assert.ok(existsSync(path.join(dir, "review.html")));
  });

  it("starting again sends nothing while the unknown row is undecided", async () => {
    const before = server.posts().length;
    const run = await live("A", "--max-images", "94");
    assert.equal(run.code, 2);
    assert.equal(run.summary.stopped.reason, "blocked-unknown");
    assert.equal(server.posts().length, before);
  });

  it("--abandon goes on without resending A6, and the approved maximum ends the run at the next row", async () => {
    const intent = jsonl(ledger).find((e) => e.rowId === "A6" && e.phase === "intent");
    const run = await live("A", "--max-images", "7", "--abandon", intent.requestId);
    assert.equal(run.code, 2, run.stdout + run.stderr);
    assert.equal(run.summary.stopped.reason, "max-images");
    assert.equal(run.summary.stopped.rowId, "A8");
    assert.equal(server.posts().filter((call) => call.body.size === "1024x1824").length, 1, "A6 was sent once and never again");
    assert.deepEqual(sizes(server.posts().slice(12)), ["1440x720"], "only A7 went out");
    assert.deepEqual(run.summary.spent, { image: 7, video: 0 });
  });
});
