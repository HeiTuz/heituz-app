import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runMatrix } from "../scripts/live-check/matrixRun.mjs";
import { matrixOf, row, startFakeServer, type FakeOptions, type Spec } from "./helpers/fakeLiveServer.ts";

// 7.2 중단 조건과 셈 규칙, one fake-server scenario each. The fake app server answers per row tag; nothing leaves loopback.
const work = mkdtempSync(path.join(tmpdir(), "live-matrix-stops-"));
after(() => rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
let seq = 0;
const freshPaths = () => {
  const dir = path.join(work, `run${seq++}`);
  return { ledgerPath: path.join(dir, "ledger.jsonl"), fixturesDir: path.join(dir, "fixtures") };
};
const results = (file: string) => readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((e) => e.type === "row" && e.phase === "result");

async function withServer<T>(options: FakeOptions, body: (server: Awaited<ReturnType<typeof startFakeServer>>) => Promise<T>) {
  const server = await startFakeServer(options);
  try { return await body(server); } finally { await server.close(); }
}
const exec = (server: { origin: string }, matrix: object, paths: ReturnType<typeof freshPaths>, extra: Record<string, unknown> = {}) => runMatrix({
  matrix, group: "A", origin: server.origin, limit: { image: 20, video: 20 }, ...paths, wait: async () => {}, followAttempts: { image: 3, video: 3 }, ...extra,
});
const by = (table: Record<string, Spec>): FakeOptions => ({ scenario: (tag) => table[tag] });
const jobError = (over: Record<string, unknown>): Spec => ({ job: { status: "error", httpStatus: 400, errorCode: "UPSTREAM", phase: "render", durationMs: 3000, ...over } });
const postBilling = jobError({ phase: "download", durationMs: 60000, errorCode: "DOWNLOAD_FAILED" }); // failed after the render began
const preBilling = jobError({});
const guard = (id: string, over: Record<string, unknown> = {}) => row(id, {
  group: "P0", guard: true, costUnits: 0, costMin: 0, costUnit: "none", costIfGuardFails: { unit: "image", n: 1 },
  judge: { methods: ["guard"], expect: { status: 400, code: "TRANSPARENT_FORMAT_CONFLICT" } }, ...over,
});

describe("live matrix executor: stop conditions of 7.2", () => {
  it("stops on two post-billing failures in a row, but not on failures apart or on pre-billing refusals", async () => {
    const rows = ["F1", "F2", "F3"].map((id) => row(id));
    await withServer(by({ F1: postBilling, F2: postBilling }), async (server) => {
      const result = await exec(server, matrixOf(rows), freshPaths());
      assert.equal(result.stopped?.reason, "post-billing-failures");
      assert.equal(result.stopped?.rowId, "F2");
      assert.deepEqual(server.posts().map((c) => c.tag), ["F1", "F2"], "F3 was not sent");
    });
    await withServer(by({ F1: postBilling, F2: postBilling }), async (server) => {
      const apart = matrixOf([row("F1"), row("K1"), row("F2"), row("F3")]);
      assert.equal((await exec(server, apart, freshPaths())).stopped, null);
    });
    await withServer(by({ F1: preBilling, F2: preBilling, F3: preBilling }), async (server) => {
      const paths = freshPaths();
      assert.equal((await exec(server, matrixOf(rows), paths)).stopped, null);
      assert.deepEqual(results(paths.ledgerPath).map((e) => e.verdicts), [["refused"], ["refused"], ["refused"]]);
    });
  });

  it("stops on 401 from the job and on 403 from the POST, keeps the WKE suffix, and a restart goes on past the refused row", async () => {
    const rows = matrixOf([row("H1"), row("H2"), row("H3")]);
    const paths = freshPaths();
    const table = { H1: jobError({ httpStatus: 401, errorCode: "UNAUTHORIZED" }), H2: { postStatus: 403, postBody: { error: "denied [WKE=abc-123]" } } };
    await withServer(by(table), async (server) => {
      const first = await exec(server, rows, paths);
      assert.equal(first.stopped?.reason, "auth");
      assert.deepEqual(server.posts().map((c) => c.tag), ["H1"]);
      const second = await exec(server, rows, paths);
      assert.equal(second.stopped?.reason, "auth");
      assert.equal(second.stopped?.wke, "[WKE=abc-123]");
      assert.deepEqual(server.posts().map((c) => c.tag), ["H1", "H2"], "H1 was not sent again");
      const third = await exec(server, rows, paths);
      assert.equal(third.stopped, null);
      assert.deepEqual(server.posts().map((c) => c.tag), ["H1", "H2", "H3"]);
    });
  });

  it("stops on 429 and keeps Retry-After; an app-side 429 costs nothing, a job-side one costs the row", async () => {
    await withServer(by({ T1: { postStatus: 429, postHeaders: { "Retry-After": "30" }, postBody: { code: "TOO_MANY_JOBS" } } }), async (server) => {
      const paths = freshPaths();
      const result = await exec(server, matrixOf([row("T1"), row("T2")]), paths);
      assert.equal(result.stopped?.reason, "rate-limit");
      assert.equal(result.stopped?.retryAfter, "30");
      assert.equal(result.spent.image, 0);
      assert.equal(server.posts("T2").length, 0);
    });
    await withServer(by({ T1: jobError({ httpStatus: 429, errorCode: "RATE_LIMITED" }) }), async (server) => {
      const result = await exec(server, matrixOf([row("T1"), row("T2")]), freshPaths());
      assert.equal(result.stopped?.reason, "rate-limit");
      assert.equal(result.spent.image, 1);
    });
  });

  it("stops when a P0 guard lets a request upstream and counts it as one image; a held guard costs nothing", async () => {
    const held = { postStatus: 400, postBody: { code: "TRANSPARENT_FORMAT_CONFLICT" } };
    await withServer(by({ P1: held, P2: { postStatus: 202 }, P3: held }), async (server) => {
      const result = await runMatrix({ matrix: matrixOf([guard("P1"), guard("P2"), guard("P3")]), group: "P0", origin: server.origin, limit: { image: 5, video: 0 }, ...freshPaths(), wait: async () => {} });
      assert.equal(result.stopped?.reason, "guard-leak");
      assert.equal(result.stopped?.rowId, "P2");
      assert.equal(result.spent.image, 1, "only the leak is paid for");
      assert.deepEqual(server.posts().map((c) => c.tag), ["P1", "P2"]);
    });
    await withServer(by({ P1: { postStatus: 400, postBody: { code: "SOMETHING_ELSE" } } }), async (server) => {
      const result = await runMatrix({ matrix: matrixOf([guard("P1")]), group: "P0", origin: server.origin, limit: { image: 5, video: 0 }, ...freshPaths(), wait: async () => {} });
      assert.equal(result.stopped?.reason, "guard-leak", "a refusal with another code is not the guard");
    });
  });

  it("does not send a guard row whose worst case passes the approved maximum, image or video", async () => {
    const videoGuard = guard("PV", { costIfGuardFails: { unit: "video", n: 1 }, endpoint: "/api/video/generate" });
    const open = (rows: object[], limit: { image: number; video: number }, server: { origin: string }) => (
      runMatrix({ matrix: matrixOf(rows), group: "P0", origin: server.origin, limit, ...freshPaths(), wait: async () => {} }));
    await withServer({ scenario: () => ({ postStatus: 202 }) }, async (server) => {
      const noImages = await open([guard("P1")], { image: 0, video: 5 }, server);
      assert.equal(noImages.stopped?.reason, "max-images");
      assert.equal(noImages.stopped?.requested, 1, "the guard's leak cost is what is checked, not its 0 units");
      const noVideos = await open([videoGuard], { image: 5, video: 0 }, server);
      assert.equal(noVideos.stopped?.reason, "max-videos");
      assert.equal(server.posts().length, 0, "nothing reached the server");
    });
    await withServer(by({ PV: { postStatus: 400, postBody: { code: "TRANSPARENT_FORMAT_CONFLICT" } } }), async (server) => {
      const result = await open([videoGuard], { image: 0, video: 1 }, server);
      assert.equal(result.stopped, null);
      assert.deepEqual(server.posts().map((c) => c.tag), ["PV"]);
    });
  });

  it("keeps a Retry-After that the job's meta carries when the 429 happened inside the job", async () => {
    await withServer(by({ T1: jobError({ httpStatus: 429, errorCode: "RATE_LIMITED", meta: { retryAfter: 45 } }) }), async (server) => {
      const result = await exec(server, matrixOf([row("T1"), row("T2")]), freshPaths());
      assert.equal(result.stopped?.reason, "rate-limit");
      assert.equal(result.stopped?.retryAfter, "45");
    });
    await withServer(by({ T1: jobError({ httpStatus: 429, errorCode: "RATE_LIMITED" }) }), async (server) => {
      assert.equal((await exec(server, matrixOf([row("T1")]), freshPaths())).stopped?.retryAfter, null, "no header and no meta: null");
    });
  });

  it("counts a video that fell back to another model as two and stops", async () => {
    const video = (id: string) => row(id, { group: "C", endpoint: "/api/video/generate", costUnit: "video" });
    const opts = (server: { origin: string }) => ({ matrix: matrixOf([video("V1"), video("V2")]), group: "C", origin: server.origin, limit: { image: 0, video: 9 }, ...freshPaths(), wait: async () => {} });
    await withServer(by({ V1: { job: { meta: { filenames: ["v.mp4"], requestedModel: "m1.5", effectiveModel: "m", modelFallback: true } } } }), async (server) => {
      const result = await runMatrix(opts(server));
      assert.equal(result.stopped?.reason, "model-fallback");
      assert.equal(result.spent.video, 2);
      assert.equal(server.posts("V2").length, 0);
    });
    const kept = { job: { meta: { filenames: ["v.mp4"], modelFallback: false } } };
    await withServer(by({ V1: kept, V2: kept }), async (server) => {
      const result = await runMatrix(opts(server));
      assert.equal(result.stopped, null);
      assert.equal(result.spent.video, 2, "no fallback: one each");
    });
  });

  it("does not send a row whose units would pass the approved maximum, and a restart with more room counts what was spent", async () => {
    const rows = matrixOf([row("M1"), row("M2", { costUnits: 3 }), row("M3")]);
    const paths = freshPaths();
    await withServer({}, async (server) => {
      const first = await exec(server, rows, paths, { limit: { image: 3, video: 0 } });
      assert.equal(first.stopped?.reason, "max-images");
      assert.equal(first.stopped?.rowId, "M2");
      assert.deepEqual(server.posts().map((c) => c.tag), ["M1"], "M2 would reach 4 of 3, so it is not sent");
      const second = await exec(server, rows, paths, { limit: { image: 4, video: 0 } });
      assert.equal(second.stopped?.reason, "max-images", "M1 is still counted: 1 + 3 fits, then M3 would be 5");
      assert.deepEqual(server.posts().map((c) => c.tag), ["M1", "M2"]);
      assert.equal(second.spent.image, 4);
    });
  });

  it("counts an app refusal as zero, a refusal that came from upstream as the row's units, and an unclear answer as sent", async () => {
    const rows = matrixOf([row("C0"), row("C1", { costUnits: 3 }), row("C2", { costUnits: 2 })]);
    await withServer(by({ C0: { postStatus: 400, postBody: { code: "APP_GUARD" } }, C1: preBilling, C2: { postStatus: 502 } }), async (server) => {
      const paths = freshPaths();
      const result = await exec(server, rows, paths);
      const counted = results(paths.ledgerPath).map((e) => e.counted.image ?? 0);
      assert.deepEqual(counted, [0, 3, 2]);
      assert.equal(result.spent.image, 5);
      assert.equal(result.stopped?.reason, "unknown");
    });
  });

  it("does not stop on ladder refusals: pre-billing 4xx at every step just moves down the ladder", async () => {
    const steps = ["S16", "S10", "S8", "S5"];
    const cond = (id: string) => ({ all: [{ id, verdict: ["refused"] }] });
    const matrix = matrixOf(steps.map((id, i) => row(id, { ladder: "refs", ...(i ? { condition: cond(steps[i - 1]!) } : {}) })), { ladders: { refs: { steps, alwaysSend: [] } } });
    await withServer(by({ S16: { postStatus: 400 }, S10: preBilling, S8: { postStatus: 400 } }), async (server) => {
      const result = await exec(server, matrix, freshPaths());
      assert.equal(result.stopped, null);
      assert.deepEqual(server.posts().map((c) => c.tag), ["S16", "S10", "S8", "S5"]);
    });
  });

  it("treats a job that never ends, a job-side 5xx, and a timeout outside 4k as unknown and stops", async () => {
    for (const spec of [{ job: null }, jobError({ httpStatus: 502, errorCode: "BAD_GATEWAY" }), jobError({ httpStatus: 504, errorCode: "OAUTH_IMAGE_TIMEOUT" })] as Spec[]) {
      await withServer(by({ X1: spec }), async (server) => {
        const result = await exec(server, matrixOf([row("X1"), row("X2")]), freshPaths());
        assert.equal(result.stopped?.reason, "unknown");
        assert.equal(server.posts("X2").length, 0);
      });
    }
  });

  it("counts a 4k deadline as a failure after billing, skips the other 4k rows, and goes on with the rest", async () => {
    const k4 = (id: string) => row(id, { timeoutCountsAsFailure: "4k" });
    const matrix = matrixOf([k4("K1"), k4("K2"), row("N1")]);
    const timeout = jobError({ httpStatus: 504, errorCode: "OAUTH_IMAGE_TIMEOUT", durationMs: 900000 });
    await withServer(by({ K1: timeout }), async (server) => {
      const result = await exec(server, matrix, freshPaths());
      assert.equal(result.stopped, null);
      assert.deepEqual(result.skipped, { K2: "skipped-after-timeout" });
      assert.deepEqual(server.posts().map((c) => c.tag), ["K1", "N1"]);
      assert.equal(result.spent.image, 2);
    });
    await withServer(by({ K1: timeout, N1: postBilling }), async (server) => {
      const result = await exec(server, matrix, freshPaths());
      assert.equal(result.stopped?.reason, "post-billing-failures", "the timeout counts toward the two in a row");
    });
  });
});
