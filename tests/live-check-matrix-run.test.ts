import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { ACCOUNT_APPROVAL, VIDEO_APPROVAL, parseArgs } from "../scripts/live-check/liveCalls.mjs";
import { executionOrder } from "../scripts/live-check/matrixPlan.mjs";
import { acquireLock } from "../scripts/live-check/matrixLedger.mjs";
import { ledgerPathFor, runMatrix, validateMatrixRun } from "../scripts/live-check/matrixRun.mjs";
import { matrixOf, row, startFakeServer, type FakeOptions } from "./helpers/fakeLiveServer.ts";

// The executor runs against a fake app server on loopback (tests/helpers/fakeLiveServer.ts). Nothing leaves this machine.
const work = mkdtempSync(path.join(tmpdir(), "live-matrix-run-"));
after(() => rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
const script = fileURLToPath(new URL("../scripts/live-check/run-live-calls.mjs", import.meta.url));
const realMatrixPath = fileURLToPath(new URL("../scripts/live-check/matrix-20261014.json", import.meta.url));
let seq = 0;
const freshPaths = () => {
  const dir = path.join(work, `run${seq++}`);
  return { ledgerPath: path.join(dir, "ledger.jsonl"), fixturesDir: path.join(dir, "fixtures") };
};
const rawLedger = (file: string) => readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line));
const readLedger = (file: string) => rawLedger(file).filter((entry) => entry.type !== "header"); // the header line only binds the ledger to its matrix
const appendLine = (file: string, entry: object) => appendFileSync(file, `${JSON.stringify(entry)}\n`);

type Paths = ReturnType<typeof freshPaths>;
async function withServer<T>(options: FakeOptions, body: (server: Awaited<ReturnType<typeof startFakeServer>>) => Promise<T>) {
  const server = await startFakeServer(options);
  try { return await body(server); } finally { await server.close(); }
}
const exec = (server: { origin: string }, matrix: object, paths: Paths, extra: Record<string, unknown> = {}) => runMatrix({
  matrix, group: "A", origin: server.origin, limit: { image: 20, video: 20 }, ...paths, wait: async () => {}, followAttempts: { image: 3, video: 3 }, ...extra,
});

describe("live matrix executor: order, receipts, dependencies", () => {
  it("runs the app-server rows first, one POST each, and a restart does not resend a row that has a receipt", async () => {
    const matrix = matrixOf([row("A1"), row("P1", { probe: true }), row("A2")]);
    const paths = freshPaths();
    await withServer({}, async (server) => {
      const first = await exec(server, matrix, paths);
      assert.deepEqual(server.posts().map((call) => call.tag), ["A1", "A2"]);
      assert.equal(first.stopped, null);
      assert.deepEqual(first.skipped, { P1: "skipped-no-probe" });
      const lines = readLedger(paths.ledgerPath).filter((entry) => entry.type === "row");
      const a1 = lines.filter((entry) => entry.rowId === "A1");
      assert.deepEqual(a1.map((entry) => entry.phase), ["intent", "result"]); // the intent is on disk before the answer
      assert.equal(a1[0].requestId, a1[1].requestId);
      await exec(server, matrix, paths);
      assert.equal(server.posts().length, 2, "restart sent nothing new");
    });
  });

  it("puts every probe row after the app-server rows of the real matrix, and no app-server row depends on a probe row", () => {
    const real = JSON.parse(readFileSync(realMatrixPath, "utf8"));
    const probeIds = new Set(real.rows.filter((r: any) => r.probe).map((r: any) => r.id));
    for (const group of ["P0", "A", "B", "C", "D"]) {
      const flags = executionOrder(real.rows, group).map((r: any) => r.probe);
      assert.equal(flags.indexOf(true) === -1 || flags.slice(flags.indexOf(true)).every(Boolean), true, `${group} order`);
    }
    for (const r of real.rows.filter((x: any) => !x.probe)) {
      const terms = [...r.requires, ...(r.condition?.all ?? r.condition?.any ?? [])];
      assert.deepEqual(terms.filter((t: any) => probeIds.has(t.id)), [], `${r.id} must not wait on a probe row`);
    }
  });

  it("sends a row only when its required row has the required verdict word, and finalizes the skip otherwise", async () => {
    const matrix = matrixOf([row("R1"), row("R2", { requires: [{ id: "R1", verdict: ["pass"] }] })]);
    await withServer({}, async (server) => {
      const yes = freshPaths();
      await exec(server, matrix, yes, { judge: async ({ row: r }: any) => (r.id === "R1" ? ["pass"] : []) });
      assert.deepEqual(server.posts().map((call) => call.tag), ["R1", "R2"]);
      const no = freshPaths();
      const result = await exec(server, matrix, no, { judge: async () => [] });
      assert.equal(result.skipped.R2, "skipped-requires-unmet");
      const sentBefore = server.posts("R2").length;
      await exec(server, matrix, no, { judge: async () => ["pass"] });
      assert.equal(server.posts("R2").length, sentBefore, "a final skip is not asked again");
    });
  });

  it("waits, without finalizing, for a verdict only a file judge can give, and goes on when a judgment line arrives", async () => {
    const matrix = matrixOf([row("J1", { judge: { methods: ["pixel"] } }), row("J2", { requires: [{ id: "J1", verdict: ["pass"] }] })]);
    const paths = freshPaths();
    await withServer({}, async (server) => {
      const first = await exec(server, matrix, paths);
      assert.equal(first.skipped.J2, "skipped-waiting");
      assert.equal(server.posts("J2").length, 0);
      appendLine(paths.ledgerPath, { type: "judgment", rowId: "J1", verdicts: ["accepted", "pass"] });
      await exec(server, matrix, paths);
      assert.equal(server.posts("J2").length, 1);
      assert.equal(server.posts("J1").length, 1, "J1 was never resent");
    });
  });

  it("keeps the outcome words when a judgment line only says pass, so the ladder still reads the step as accepted", async () => {
    const ladders = { refs: { steps: ["L16", "L10"], alwaysSend: [] } };
    const matrix = matrixOf([
      row("L16", { ladder: "refs", judge: { methods: ["pixel"] } }),
      row("L10", { ladder: "refs", condition: { all: [{ id: "L16", verdict: ["refused"] }] } }),
    ], { ladders });
    const paths = freshPaths();
    await withServer({}, async (server) => {
      assert.equal((await exec(server, matrix, paths)).skipped.L10, "skipped-waiting");
      appendLine(paths.ledgerPath, { type: "judgment", rowId: "L16", verdicts: ["pass"] });
      const result = await exec(server, matrix, paths);
      assert.equal(result.skipped.L10, "implied-by-L16");
      assert.deepEqual(server.posts().map((call) => call.tag), ["L16"]);
    });
  });

  it("lets one executor at a time use a ledger, frees it afterwards, and refuses to continue it with another matrix", async () => {
    const matrix = matrixOf([row("A1")]);
    const paths = freshPaths();
    await withServer({}, async (server) => {
      const release = await acquireLock(paths.ledgerPath);
      await assert.rejects(exec(server, matrix, paths), /LEDGER_LOCKED/);
      assert.equal(server.posts().length, 0, "the second executor sent nothing");
      await release();
      await exec(server, matrix, paths);
      await (await acquireLock(paths.ledgerPath))();
      await assert.rejects(exec(server, matrixOf([row("A1"), row("A2")]), paths), /LEDGER_MATRIX_MISMATCH/);
      assert.equal(server.posts().length, 1);
      assert.equal(rawLedger(paths.ledgerPath).filter((entry) => entry.type === "header").length, 1);
    });
  });

  it("puts the ledger under the repository root whatever the cwd, unless --out is absolute", () => {
    const where = ledgerPathFor({ out: "output/live-check", matrix: "elsewhere/copy-of-m.json" });
    assert.equal(where, path.join(fileURLToPath(new URL("../", import.meta.url)), "output/live-check/copy-of-m/ledger.jsonl"));
    assert.equal(ledgerPathFor({ out: "/abs/out", matrix: "m.json" }), "/abs/out/m/ledger.jsonl");
  });

  it("evaluates conditions on refusals and labels a redundant ladder step implied-by instead of sending it", async () => {
    const steps = ["L16", "L10", "L8"];
    const ladders = { refs: { steps, alwaysSend: [] } };
    const cond = (id: string) => ({ all: [{ id, verdict: ["refused"] }] });
    const matrix = matrixOf([
      row("L16", { ladder: "refs" }), row("L10", { ladder: "refs", condition: cond("L16") }), row("L8", { ladder: "refs", condition: cond("L10") }),
    ], { ladders });
    await withServer({}, async (server) => {
      const accepted = await exec(server, matrix, freshPaths());
      assert.deepEqual(server.posts().map((call) => call.tag), ["L16"]);
      assert.deepEqual(accepted.skipped, { L10: "implied-by-L16", L8: "implied-by-L16" });
    });
    await withServer({ scenario: (tag) => (tag === "L16" ? { postStatus: 400, postBody: { code: "TOO_MANY" } } : undefined) }, async (server) => {
      const result = await exec(server, matrix, freshPaths());
      assert.deepEqual(server.posts().map((call) => call.tag), ["L16", "L10"]);
      assert.deepEqual(result.skipped, { L8: "implied-by-L10" });
    });
    await withServer({}, async (server) => {
      const plain = matrixOf([row("C1"), row("C2", { condition: cond("C1") })]);
      assert.equal((await exec(server, plain, freshPaths())).skipped.C2, "skipped-condition-unmet");
    });
  });

  it("notes reuse rows without sending anything", async () => {
    const matrix = matrixOf([row("R0-1", { endpoint: null, body: null, reuse: true, costUnits: 0, judge: { methods: ["recorded"] } })]);
    await withServer({}, async (server) => {
      const paths = freshPaths();
      await exec(server, matrix, paths);
      assert.equal(server.posts().length, 0);
      assert.deepEqual(readLedger(paths.ledgerPath).map((entry) => entry.status), ["recorded"]);
    });
  });
});

describe("live matrix executor: unknown rows", () => {
  const rows = () => matrixOf([row("U1"), row("U2"), row("U3", { requires: [{ id: "U1", verdict: ["pass"] }] })]);
  const unknownFirst: FakeOptions = { scenario: (tag, nth) => (tag === "U1" && nth === 1 ? { postStatus: 502, postBody: { outcome: "unknown", attemptId: "att_1" } } : undefined) };

  it("stops at the first unknown, blocks a restart until the operator decides, and never resends by itself", async () => {
    const paths = freshPaths();
    await withServer(unknownFirst, async (server) => {
      const first = await exec(server, rows(), paths);
      assert.equal(first.stopped?.reason, "unknown");
      assert.deepEqual(server.posts().map((call) => call.tag), ["U1"]);
      const again = await exec(server, rows(), paths);
      assert.equal(again.stopped?.reason, "blocked-unknown");
      assert.equal(server.posts().length, 1);
      await assert.rejects(exec(server, rows(), paths, { abandon: "att_nope" }), /ABANDON_NOT_FOUND/);
      assert.equal(server.posts().length, 1);
    });
  });

  it("--abandon keeps the units counted, skips what depended on the row, and goes on", async () => {
    const paths = freshPaths();
    await withServer(unknownFirst, async (server) => {
      await exec(server, rows(), paths);
      const result = await exec(server, rows(), paths, { abandon: "att_1" });
      assert.equal(result.stopped, null);
      assert.deepEqual(server.posts().map((call) => call.tag), ["U1", "U2"]);
      assert.equal(result.skipped.U3, "skipped-after-abandon");
      assert.equal(result.spent.image, 2, "U1 stays counted after the abandon");
    });
  });

  it("--supersede sends that row once more with supersedesAttemptId and counts it again", async () => {
    const paths = freshPaths();
    await withServer(unknownFirst, async (server) => {
      await exec(server, rows(), paths);
      const result = await exec(server, rows(), paths, { supersede: "att_1" });
      assert.equal(result.stopped, null);
      const u1 = server.posts("U1");
      assert.equal(u1.length, 2);
      assert.equal("supersedesAttemptId" in u1[0]!.body, false);
      assert.equal(u1[1]!.body.supersedesAttemptId, "att_1");
      assert.notEqual(u1[0]!.body.requestId, u1[1]!.body.requestId);
      assert.equal(result.spent.image, 4, "U1 twice, U2, U3");
    });
  });
});

describe("live matrix executor: probe server and settings", () => {
  const rows = () => matrixOf([
    row("N1"), row("Q1", { probe: true }), row("Q2", { probe: true, probeEnv: { ENVX: "900" } }), row("Q3", { probe: true, probeEnv: { ENVX: "1" } }),
    row("Q4", { probe: true, probeNeeds: ["EDIT_CAP"], onProbeNeedsUnmet: "skipped-probe-incomplete" }),
  ]);

  it("sends no probe row to a server that is not a probe build, and sends them once one is", async () => {
    const paths = freshPaths();
    await withServer({}, async (installed) => {
      const result = await exec(installed, rows(), paths);
      assert.deepEqual(installed.posts().map((call) => call.tag), ["N1"]);
      assert.deepEqual(result.skipped, { Q1: "skipped-no-probe", Q2: "skipped-no-probe", Q3: "skipped-no-probe", Q4: "skipped-no-probe" });
    });
    await withServer({ health: { probe: true, probeEnv: { ENVX: "900" } } }, async (probe) => {
      const result = await exec(probe, rows(), paths);
      assert.deepEqual(probe.posts().map((call) => call.tag), ["Q1", "Q2"]);
      assert.deepEqual(result.skipped, { Q3: "skipped-probe-env-unmet", Q4: "skipped-probe-incomplete" });
    });
  });

  it("refuses a server that does not identify as imggen2", async () => {
    await withServer({ health: { app: "something-else" } }, async (server) => {
      await assert.rejects(exec(server, matrixOf([row("N1")]), freshPaths()), /NOT_IMGGEN2/);
      assert.equal(server.posts().length, 0);
    });
  });

  it("opens a guard row only over the verified official cap, otherwise skips it", async () => {
    const tiles = Array.from({ length: 17 }, (_, i) => "tile-" + String(i + 1).padStart(2, "0"));
    const guarded = (count: number) => matrixOf([row("G1", { fixtures: tiles.slice(0, count), preflight: { source: "/api/capabilities", field: "defaultReferenceLimit", official: 16, onFail: "skipped-guard-unsafe", onWithinCap: "skipped-guard-within-cap" } })]);
    const withTiles = async () => {
      const paths = freshPaths();
      const { mkdir, writeFile } = await import("node:fs/promises");
      await mkdir(paths.fixturesDir, { recursive: true });
      await Promise.all(tiles.map((t) => writeFile(path.join(paths.fixturesDir, t + ".png"), "x")));
      return paths;
    };
    const cases: Array<[Record<string, unknown>, number, string]> = [
      [{ nested: { defaultReferenceLimit: 5 } }, 17, "skipped-guard-unsafe"],
      [{ nested: { defaultReferenceLimit: 16 } }, 16, "skipped-guard-within-cap"],
      [{ nested: { defaultReferenceLimit: 20 } }, 17, "skipped-guard-within-cap"],
    ];
    for (const [capabilities, count, status] of cases) {
      await withServer({ capabilities }, async (server) => {
        assert.equal((await exec(server, guarded(count), await withTiles())).skipped.G1, status);
        assert.equal(server.posts().length, 0);
      });
    }
  });

  it("skips video rows before the first send when the tool that judges them is missing", async () => {
    const matrix = matrixOf([row("V1", { group: "C", costUnit: "video", endpoint: "/api/video/generate" })], { groupGates: { C: { requiresTool: "ffprobe", onMissing: "skipped-no-ffprobe" } } });
    await withServer({}, async (server) => {
      const missing = await runMatrix({ matrix, group: "C", origin: server.origin, limit: { image: 0, video: 5 }, ...freshPaths(), wait: async () => {}, hasTool: () => false });
      assert.deepEqual(missing.skipped, { V1: "skipped-no-ffprobe" });
      assert.equal(server.posts().length, 0);
      await runMatrix({ matrix, group: "C", origin: server.origin, limit: { image: 0, video: 5 }, ...freshPaths(), wait: async () => {}, hasTool: () => true });
      assert.equal(server.posts("V1").length, 1);
    });
  });

  const configRow = () => row("S1", { config: { path: "/api/config/grok-planner", read: "GET", write: "PATCH", field: "model", value: "grok-4.5", restore: "before" } });

  it("writes the old setting to the ledger before changing it and restores it however the row ends", async () => {
    for (const job of [undefined, { status: "error", httpStatus: 400, errorCode: "BAD" }]) {
      const paths = freshPaths();
      let seen = "";
      let fake: Awaited<ReturnType<typeof startFakeServer>>;
      fake = await startFakeServer({ scenario: () => { seen = fake.planner(); return job ? { job } : undefined; } });
      try {
        await exec(fake, matrixOf([configRow()]), paths);
        assert.equal(seen, "grok-4.5", "the row ran with the changed setting");
        assert.equal(fake.planner(), "grok-4.3");
        assert.deepEqual(fake.patches().map((call) => call.body.model), ["grok-4.5", "grok-4.3"]);
        const kinds = readLedger(paths.ledgerPath).map((entry) => `${entry.type}:${entry.phase}`);
        assert.deepEqual(kinds, ["config:before", "row:intent", "config:restored", "row:result"]);
        assert.equal(readLedger(paths.ledgerPath)[0].value, "grok-4.3");
      } finally { await fake.close(); }
    }
  });

  it("restores a setting an earlier run left changed before it does anything else, and stops when it cannot", async () => {
    const seed = (file: string, origin: string, set: string) => {
      mkdirSync(path.dirname(file), { recursive: true });
      appendLine(file, { type: "config", phase: "before", rowId: "S1", origin, path: "/api/config/grok-planner", write: "PATCH", field: "model", value: "grok-4.2", set });
    };
    const paths = freshPaths();
    await withServer({}, async (server) => {
      seed(paths.ledgerPath, server.origin, "grok-4.5");
      await exec(server, matrixOf([row("N1")]), paths);
      assert.equal(server.planner(), "grok-4.2");
      const order = server.calls.filter((call) => call.method !== "GET" || call.path === "/api/inflight").map((call) => call.method);
      assert.equal(order[0], "PATCH", "restore came before the first POST");
    });
    const stuck = freshPaths();
    await withServer({ patchStatus: 500 }, async (server) => {
      seed(stuck.ledgerPath, server.origin, "x");
      const result = await exec(server, matrixOf([row("N1")]), stuck);
      assert.equal(result.stopped?.reason, "config-restore-failed");
      assert.equal(server.posts().length, 0);
    });
  });
});

describe("live matrix executor: request bodies and arguments", () => {
  it("attaches fixtures the way the routes read them and refuses to start when one is missing", async () => {
    const paths = freshPaths();
    const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: "#f00" } }).png().toBuffer();
    const jpg = await sharp({ create: { width: 2, height: 2, channels: 3, background: "#0f0" } }).jpeg().toBuffer();
    const matrix = matrixOf([
      row("F1", { fixtures: ["tile-01", "tile-02"], fixtureRole: "references", promptRef: "TILE_PROMPT" }),
      row("F2", { endpoint: "/api/edit", fixtures: ["photo-src.jpg", "mask-center.png"], fixtureRole: "image+mask" }),
      row("F3", { endpoint: "/api/video/generate", fixtures: ["tile-01"], fixtureRole: "references", referenceAudios: { take: 3 } }),
      row("F4", { endpoint: "/api/video/generate", fixtures: ["photo-src.jpg"], fixtureRole: "sourceImage" }),
      row("F5", { fixtures: ["prompt-4000"], fixtureRole: "prompt" }),
    ]);
    const videoDone = { job: { meta: { filenames: ["v.mp4"], modelFallback: null } } }; // a finished video with unreadable model fields would stop the run
    await withServer({ scenario: (tag) => (tag === "F3" || tag === "F4" ? videoDone : undefined) }, async (server) => {
      await assert.rejects(exec(server, matrix, paths), /FIXTURE_MISSING/);
      assert.equal(server.calls.length, 0, "nothing went out, not even a health check");
      mkdirSync(paths.fixturesDir, { recursive: true });
      for (const name of ["tile-01.png", "tile-02.png", "mask-center.png"]) writeFileSync(path.join(paths.fixturesDir, name), png);
      writeFileSync(path.join(paths.fixturesDir, "photo-src.jpg"), jpg);
      writeFileSync(path.join(paths.fixturesDir, "prompt-4000.txt"), "x".repeat(4000));
      await exec(server, matrix, paths);
      const [f1, f2, f3, f4, f5] = ["F1", "F2", "F3", "F4", "F5"].map((tag) => server.posts(tag)[0]!.body);
      assert.equal(f1.references.length, 2);
      assert.match(f1.references[0], /^data:image\/png;base64,/);
      assert.equal(f1.prompt, "tile prompt");
      assert.match(f2.image, /^data:image\/png;base64,/, "the jpeg source is sent as PNG for /api/edit");
      assert.match(f2.mask, /^data:image\/png;base64,/);
      assert.deepEqual(f3.referenceAudios, ["ara", "eve", "leo"]);
      assert.equal(f3.referenceImages.length, 1);
      assert.match(f4.sourceImage, /^data:image\/jpeg;base64,/);
      assert.equal(f5.prompt.length, 4000);
    });
  });

  it("checks the group, the approval phrase, loopback and the maximum before any send", () => {
    const matrix = matrixOf([row("A1"), row("C1", { group: "C", costUnit: "video" }), row("E1", { group: "E" })]);
    const base = ["--matrix", "m.json", "--yes", "--server", "http://127.0.0.1:9", "--group", "A", "--approval", ACCOUNT_APPROVAL, "--max-images", "3"];
    const opts = (...over: string[]) => parseArgs([...base, ...over]);
    assert.equal(validateMatrixRun(opts(), matrix).origin, "http://127.0.0.1:9");
    assert.throws(() => validateMatrixRun({ ...opts(), group: null }, matrix), /GROUP_REQUIRED/);
    assert.throws(() => validateMatrixRun(opts("--approval", "no"), matrix), /APPROVAL_REQUIRED/);
    assert.throws(() => validateMatrixRun(opts("--server", "https://example.com"), matrix), /NOT_LOOPBACK/);
    assert.throws(() => validateMatrixRun({ ...opts(), maxImages: null }, matrix), /MAX_IMAGES_REQUIRED/);
    assert.throws(() => validateMatrixRun(opts("--step", "grok-1"), matrix), /STEP_WITH_MATRIX/);
    assert.throws(() => validateMatrixRun(opts("--group", "E"), matrix), /GROUP_UNSUPPORTED/);
    assert.throws(() => validateMatrixRun(opts("--group", "C"), matrix), /APPROVAL_REQUIRED/); // video has its own phrase
    assert.throws(() => validateMatrixRun(opts("--group", "C", "--approval", VIDEO_APPROVAL), matrix), /MAX_VIDEOS_REQUIRED/);
    assert.equal(validateMatrixRun(opts("--group", "C", "--approval", VIDEO_APPROVAL, "--max-videos", "2"), matrix).limit.video, 2);
    assert.throws(() => parseArgs(["--max-images", "many"]), /MAX_INVALID/);
    assert.equal(parseArgs(["--abandon", "att_1"]).abandon, "att_1");
  });

  it("prints the matrix plan and sends nothing without --yes", () => {
    const run = spawnSync(process.execPath, [script, "--matrix", realMatrixPath, "--group", "A", "--server", "http://127.0.0.1:1"], { encoding: "utf8" });
    assert.equal(run.status, 0);
    assert.match(run.stdout, /드라이런/);
    assert.match(run.stdout, /A17 \[탐색 서버\]/);
  });
});
