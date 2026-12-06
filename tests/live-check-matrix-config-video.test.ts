import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { VIDEO_FOLLOW_MS, followAttemptsFor, runMatrix } from "../scripts/live-check/matrixRun.mjs";
import { matrixOf, row, startFakeServer, type FakeOptions, type Spec } from "./helpers/fakeLiveServer.ts";

// 9절 7번(영상 추적과 모델 영수증)과 8번(설정 변경 복원). The fake app server stands in for the person's own server on loopback.
const work = mkdtempSync(path.join(tmpdir(), "live-matrix-h4-"));
after(() => rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
let seq = 0;
const freshPaths = () => {
  const dir = path.join(work, `run${seq++}`);
  return { ledgerPath: path.join(dir, "ledger.jsonl"), fixturesDir: path.join(dir, "fixtures") };
};
type Paths = ReturnType<typeof freshPaths>;
const ledgerOf = (file: string) => readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line));
const resultsOf = (file: string) => ledgerOf(file).filter((entry) => entry.type === "row" && entry.phase === "result");

async function withServer<T>(options: FakeOptions, body: (server: Awaited<ReturnType<typeof startFakeServer>>) => Promise<T>) {
  const server = await startFakeServer(options);
  try { return await body(server); } finally { await server.close(); }
}
const exec = (server: { origin: string }, matrix: object, paths: Paths, extra: Record<string, unknown> = {}) => runMatrix({
  matrix, group: "A", origin: server.origin, limit: { image: 20, video: 20 }, ...paths, wait: async () => {}, followAttempts: { image: 3, video: 3 }, ...extra,
});
const execVideo = (server: { origin: string }, matrix: object, paths: Paths, extra: Record<string, unknown> = {}) => exec(server, matrix, paths, { group: "C", ...extra });
const video = (id: string, over: Record<string, unknown> = {}) => row(id, { group: "C", endpoint: "/api/video/generate", costUnit: "video", ...over });
const by = (table: Record<string, Spec>): FakeOptions => ({ scenario: (tag) => table[tag] });
const wordsOf = (entry: { verdicts: string[] }) => entry.verdicts.filter((word) => word !== "pass"); // the default judge adds pass/fail on top of the outcome words
const savedVideo = (fields: Record<string, unknown>) => (requestId: string) => [{ requestId, video: fields }];

describe("live matrix executor: setting restore (9절 8번)", () => {
  const configRow = () => row("S1", { config: { path: "/api/config/grok-planner", read: "GET", write: "PATCH", field: "model", value: "grok-4.5", restore: "before" } });
  const danglingFor = (origin: string | undefined, value = "grok-4.2") => ({ type: "config", phase: "before", rowId: "S1", origin, path: "/api/config/grok-planner", write: "PATCH", field: "model", value, set: "grok-4.5" });
  const seedLedger = (paths: Paths, ...entries: object[]) => {
    mkdirSync(path.dirname(paths.ledgerPath), { recursive: true });
    for (const entry of entries) appendFileSync(paths.ledgerPath, `${JSON.stringify(entry)}\n`);
  };

  it("restores a left-over setting before the fixture check, so a start that cannot go on still leaves the server as it was", async () => {
    const paths = freshPaths();
    const needsFixture = row("F1", { fixtures: ["tile-01"], fixtureRole: "references" });
    await withServer({}, async (server) => {
      seedLedger(paths, danglingFor(server.origin));
      await assert.rejects(exec(server, matrixOf([needsFixture]), paths), /LIVE_CHECK_FIXTURE_MISSING/);
      assert.equal(server.planner(), "grok-4.2");
      assert.equal(server.posts().length, 0);
      const restored = ledgerOf(paths.ledgerPath).filter((entry) => entry.type === "config" && entry.phase === "restored");
      assert.deepEqual(restored.map((entry) => [entry.rowId, entry.recovered]), [["S1", true]]);
    });
  });

  it("counts a 200 that changed nothing as a failed restore, keeps the entry open, and a later start finishes the restore first", async () => {
    const paths = freshPaths();
    let sticks = false;
    await withServer({ patchIgnored: (model) => !sticks && model === "grok-4.3" }, async (server) => {
      const first = await exec(server, matrixOf([configRow(), row("N1")]), paths);
      assert.equal(first.stopped?.reason, "config-restore-failed");
      assert.equal(server.planner(), "grok-4.5", "the setting really is still changed");
      assert.equal(server.posts("N1").length, 0, "the run ended at the row");
      assert.equal(ledgerOf(paths.ledgerPath).some((entry) => entry.type === "config" && entry.phase === "restored"), false);
      sticks = true;
      const second = await exec(server, matrixOf([configRow(), row("N1")]), paths);
      assert.equal(second.stopped, null);
      assert.equal(server.posts("S1").length, 1, "the row with a receipt is not sent again");
      assert.equal(server.planner(), "grok-4.3");
      assert.equal(ledgerOf(paths.ledgerPath).filter((entry) => entry.type === "config" && entry.recovered).length, 1);
    });
  });

  it("restores only the entries recorded for this server and reports the others", async () => {
    const paths = freshPaths();
    await withServer({}, async (server) => {
      seedLedger(paths, danglingFor("http://127.0.0.1:1"));
      const result = await exec(server, matrixOf([row("N1")]), paths);
      assert.equal(result.stopped, null);
      assert.deepEqual(result.foreignConfigs, [{ rowId: "S1", origin: "http://127.0.0.1:1" }]);
      assert.equal(server.patches().length, 0, "another server's setting is not written here");
      assert.equal(ledgerOf(paths.ledgerPath).some((entry) => entry.type === "config" && entry.phase === "restored"), false);
    });
    const legacy = freshPaths();
    await withServer({}, async (server) => {
      seedLedger(legacy, danglingFor(undefined));
      assert.deepEqual((await exec(server, matrixOf([row("N1")]), legacy)).foreignConfigs, [{ rowId: "S1", origin: null }]);
      assert.equal(server.patches().length, 0);
    });
  });

  it("does not write a left-over setting again when it already reads as the recorded value", async () => {
    const paths = freshPaths();
    await withServer({}, async (server) => {
      seedLedger(paths, danglingFor(server.origin, "grok-4.3")); // the server really is at grok-4.3: the operator put it back by hand
      const result = await exec(server, matrixOf([row("N1")]), paths);
      assert.equal(result.stopped, null);
      assert.equal(server.patches().length, 0);
      assert.deepEqual(ledgerOf(paths.ledgerPath).filter((entry) => entry.type === "config" && entry.phase === "restored").map((entry) => entry.recovered), [true]);
    });
  });

  it("skips a config row whose change was accepted but not applied, instead of billing it under the old setting", async () => {
    const paths = freshPaths();
    await withServer({ patchIgnored: (model) => model === "grok-4.5" }, async (server) => {
      const result = await exec(server, matrixOf([configRow(), row("N1")]), paths);
      assert.equal(result.stopped, null);
      assert.equal(result.skipped.S1, "skipped-config-change-failed");
      assert.equal(server.posts("S1").length, 0);
      assert.equal(server.posts("N1").length, 1, "the run goes on");
      assert.equal(server.planner(), "grok-4.3");
      const config = ledgerOf(paths.ledgerPath).filter((entry) => entry.type === "config");
      assert.deepEqual(config.map((entry) => [entry.phase, entry.origin]), [["before", server.origin], ["restored", undefined]]);
    });
  });

  it("restores when the row itself blows up, and when that restore fails too the run stops with the reason instead of throwing", async () => {
    const boom = async () => { throw Error("boom"); };
    const never = { scenario: () => ({ job: null }) };
    await withServer(never, async (server) => {
      await assert.rejects(exec(server, matrixOf([configRow()]), freshPaths(), { wait: boom }), /boom/);
      assert.equal(server.planner(), "grok-4.3");
      assert.deepEqual(server.patches().map((call) => call.body.model), ["grok-4.5", "grok-4.3"]);
    });
    await withServer({ ...never, patchIgnored: (model) => model === "grok-4.3" }, async (server) => {
      const stopped = (await exec(server, matrixOf([configRow()]), freshPaths(), { wait: boom })).stopped;
      assert.equal(stopped?.reason, "config-restore-failed");
      assert.equal(stopped?.error, "boom");
    });
  });
});

describe("live matrix executor: video tracking and model receipts (9절 7번)", () => {
  const fieldsOk = { requestedModel: "grok-imagine-video-1.5", effectiveModel: "grok-imagine-video-1.5", modelFallback: null };

  it("follows a video row for its own, longer polling budget than an image row", async () => {
    const never = { scenario: () => ({ job: null }) };
    const inflightReads = (server: { calls: { path: string }[] }) => server.calls.filter((call) => call.path === "/api/inflight").length;
    await withServer(never, async (server) => {
      const result = await execVideo(server, matrixOf([video("V1")]), freshPaths(), { followAttempts: { image: 2, video: 5 } });
      assert.equal(result.stopped?.reason, "unknown");
      assert.equal(inflightReads(server), 5);
    });
    await withServer(never, async (server) => {
      await exec(server, matrixOf([row("A1")]), freshPaths(), { followAttempts: { image: 2, video: 5 } });
      assert.equal(inflightReads(server), 2);
    });
    const spare = row("V2", { costUnit: "video" });
    assert.equal(followAttemptsFor({}, spare), Math.ceil(VIDEO_FOLLOW_MS / 2000));
    assert.equal(VIDEO_FOLLOW_MS, 30 * 60 * 1000);
    assert.equal(followAttemptsFor({}, row("A2")), 150);
    assert.equal(followAttemptsFor({}, row("A3", { probeEnv: { IMGGEN2_OAUTH_GENERATION_TIMEOUT_MS: "900000" } })), 510);
  });

  it("copies requestedModel, effectiveModel and modelFallback from the job's meta into the receipt without asking the saved result", async () => {
    await withServer(by({ V1: { job: { meta: { filename: "v.mp4", ...fieldsOk } } } }), async (server) => {
      const paths = freshPaths();
      await execVideo(server, matrixOf([video("V1")]), paths);
      assert.deepEqual(resultsOf(paths.ledgerPath)[0].video, { ...fieldsOk, source: "job-meta" });
      assert.equal(server.calls.some((call) => call.path === "/api/history"), false);
    });
  });

  it("reads the saved result when the job's meta has only the filename, as the server writes it today", async () => {
    const asked: string[] = [];
    const history = (requestId: string) => { asked.push(requestId); return savedVideo(fieldsOk)(requestId); };
    await withServer({ scenario: () => ({ job: { meta: { filename: "v.mp4", xaiVideoRequestId: "x" } } }), history }, async (server) => {
      const paths = freshPaths();
      const result = await execVideo(server, matrixOf([video("V1")]), paths);
      const [entry] = resultsOf(paths.ledgerPath);
      assert.deepEqual(entry.video, { ...fieldsOk, source: "history" });
      assert.deepEqual(wordsOf(entry), ["accepted"]);
      assert.equal(result.stopped, null);
      assert.deepEqual(asked, [entry.requestId], "asked once, by the row's own request id");
    });
  });

  it("stops and counts two when only the saved result shows the app swapped the model", async () => {
    const swapped = { requestedModel: "grok-imagine-video-1.5", effectiveModel: "grok-imagine-video", modelFallback: { from: "grok-imagine-video-1.5", to: "grok-imagine-video" } };
    await withServer({ scenario: () => ({ job: { meta: { filename: "v.mp4" } } }), history: savedVideo(swapped) }, async (server) => {
      const paths = freshPaths();
      const result = await execVideo(server, matrixOf([video("V1"), video("V2")]), paths);
      assert.equal(result.stopped?.reason, "model-fallback");
      assert.equal(result.spent.video, 2);
      assert.equal(server.posts("V2").length, 0);
      const [entry] = resultsOf(paths.ledgerPath);
      assert.deepEqual(entry.video.modelFallback, swapped.modelFallback);
      assert.deepEqual(wordsOf(entry), ["accepted", "model-fallback"]);
    });
  });

  it("stops after a finished video whose model fields cannot be read, after asking the saved result twice", async () => {
    await withServer({}, async (server) => {
      const paths = freshPaths();
      const result = await execVideo(server, matrixOf([video("V1"), video("V2")]), paths);
      assert.equal(result.stopped?.reason, "model-unverified");
      assert.equal(server.posts("V2").length, 0, "the next video is not billed blind");
      assert.equal(result.spent.video, 1);
      const [done] = resultsOf(paths.ledgerPath);
      assert.deepEqual(done.video, { requestedModel: null, effectiveModel: null, modelFallback: null, source: "none" });
      assert.deepEqual(wordsOf(done), ["accepted", "model-unverified"]);
      assert.equal(server.calls.filter((call) => call.path === "/api/history").length, 2);
    });
  });

  it("reads the saved result on the second try when the first read had nothing", async () => {
    let reads = 0;
    const history = (requestId: string) => (++reads === 1 ? [] : savedVideo(fieldsOk)(requestId));
    await withServer({ scenario: () => ({ job: { meta: { filename: "v.mp4" } } }), history }, async (server) => {
      const paths = freshPaths();
      const result = await execVideo(server, matrixOf([video("V1")]), paths);
      assert.equal(result.stopped, null);
      assert.equal(resultsOf(paths.ledgerPath)[0].video.source, "history");
    });
  });

  it("counts two and stops when the requested and the effective model differ even though modelFallback is absent or null", async () => {
    const differ = { requestedModel: "grok-imagine-video-1.5", effectiveModel: "grok-imagine-video" };
    for (const modelFallback of [{}, { modelFallback: null }]) {
      await withServer({ scenario: () => ({ job: { meta: { filename: "v.mp4" } } }), history: savedVideo({ ...differ, ...modelFallback }) }, async (server) => {
        const paths = freshPaths();
        const result = await execVideo(server, matrixOf([video("V1"), video("V2")]), paths);
        assert.equal(result.stopped?.reason, "model-fallback");
        assert.equal(result.spent.video, 2);
        assert.equal(server.posts("V2").length, 0);
        assert.deepEqual(wordsOf(resultsOf(paths.ledgerPath)[0]), ["accepted", "model-fallback"]);
      });
    }
  });

  it("counts two and stops on a failed video whose job meta carries a modelFallback, and leaves a failed video without one alone", async () => {
    const failed = { status: "error", httpStatus: 400, errorCode: "UPSTREAM", phase: "render", durationMs: 3000 };
    await withServer(by({ V1: { job: { ...failed, meta: { modelFallback: { from: "a", to: "b" } } } } }), async (server) => {
      const result = await execVideo(server, matrixOf([video("V1"), video("V2")]), freshPaths());
      assert.equal(result.stopped?.reason, "model-fallback");
      assert.equal(result.spent.video, 2);
    });
    await withServer(by({ V1: { job: failed } }), async (server) => {
      const paths = freshPaths();
      const result = await execVideo(server, matrixOf([video("V1")]), paths);
      assert.equal(result.stopped, null);
      const [entry] = resultsOf(paths.ledgerPath);
      assert.equal(entry.video.source, "none");
      assert.equal(entry.verdicts.includes("model-unverified"), false);
      assert.equal(server.calls.some((call) => call.path === "/api/history"), false, "a failed job has no saved result to ask for");
    });
  });
});
