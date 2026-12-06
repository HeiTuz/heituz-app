import { after, describe, it, mock } from "node:test";
import http from "node:http";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { createFileJudge } from "../scripts/live-check/matrixJudge.mjs";
import { fetchResultFiles } from "../scripts/live-check/matrixFiles.mjs";
import { runMatrix, matrixMain } from "../scripts/live-check/matrixRun.mjs";
import { ACCOUNT_APPROVAL } from "../scripts/live-check/liveCalls.mjs";
import { matrixOf, row, startFakeServer } from "./helpers/fakeLiveServer.ts";

// Synthetic images only: the judge is exercised against a fake app server on loopback. Nothing leaves this machine.
const work = mkdtempSync(path.join(tmpdir(), "live-matrix-judge-"));
after(() => rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
let seq = 0;
const freshDir = () => path.join(work, `run${seq++}`);

type Rgba = [number, number, number, number?];
async function drawn(width: number, height: number, pixel: (x: number, y: number) => Rgba, format: "png" | "jpeg" | "webp" = "png") {
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [r, g, b, a = 255] = pixel(x, y);
      data.set([r, g, b, a], (y * width + x) * 4);
    }
  }
  return sharp(data, { raw: { width, height, channels: 4 } })[format]().toBuffer();
}
const solid = (width: number, height: number, rgb: [number, number, number] = [200, 200, 200], format: "png" | "jpeg" | "webp" = "png") => drawn(width, height, () => rgb, format);
const readJsonl = (file: string) => readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));

interface Item { bytes?: Buffer | Buffer[]; ext?: string; meta?: Record<string, unknown>; video?: boolean }
function scene(items: Record<string, Item>) {
  const files: Record<string, Buffer> = {};
  const scenario = (tag: string) => {
    const item = items[tag];
    if (!item) return undefined;
    if (item.video) {
      files[`${tag}.mp4`] = Buffer.from("not a real video");
      return { job: { kind: "video", meta: { filename: `${tag}.mp4`, requestedModel: "m", effectiveModel: "m", modelFallback: null, ...item.meta } } };
    }
    const names = [item.bytes ?? Buffer.alloc(0)].flat().map((bytes, index) => {
      const name = `${tag}-${index}.${item.ext ?? "png"}`;
      files[name] = bytes;
      return name;
    });
    return { job: { meta: { filenames: names, imageCount: names.length, ...item.meta } } };
  };
  return { files, scenario };
}
const imageRow = (id: string, judge: Record<string, any>, over: Record<string, any> = {}) => row(id, { judge, ...over, body: { provider: "oauth", n: 1, async: true, testTag: id, ...over.body } });

async function judgeRun(rows: Record<string, any>[], items: Record<string, Item>, extra: { group?: string; judgeOptions?: Record<string, any>; dir?: string; acceptK?: string } = {}) {
  const { files, scenario } = scene(items);
  const server = await startFakeServer({ scenario, files });
  const dir = extra.dir ?? freshDir();
  try {
    const result = await runMatrix({
      acceptK: extra.acceptK ?? null, matrix: matrixOf(rows), group: extra.group ?? "A", origin: server.origin, limit: { image: 20, video: 20 }, ledgerPath: path.join(dir, "ledger.jsonl"),
      fixturesDir: path.join(dir, "fixtures"), wait: async () => {}, followAttempts: { image: 3, video: 3 }, judge: createFileJudge({ outDir: dir, ...extra.judgeOptions }),
    });
    const ledger = readJsonl(path.join(dir, "ledger.jsonl")).filter((e) => e.type === "row" && e.phase === "result");
    const verdicts = existsSync(path.join(dir, "verdicts.jsonl")) ? readJsonl(path.join(dir, "verdicts.jsonl")) : [];
    return { result, dir, server, words: (id: string) => ledger.find((e) => e.rowId === id)?.verdicts as string[] | undefined, verdicts };
  } finally {
    await server.close();
  }
}

// matrixMain prints for a person. node:test reports over this process's stdout, and the runner (seen on Node 26.5) fails the whole
// file when printed text that starts with non-ASCII bytes arrives in the same read as a report frame. So the lines are collected here.
async function mainRun(origin: string, matrixPath: string, out: string) {
  const lines: string[] = [];
  const log = mock.method(console, "log", (...args: unknown[]) => { lines.push(args.join(" ")); });
  try {
    const code = await matrixMain({ yes: true, server: origin, approval: ACCOUNT_APPROVAL, group: "A", matrix: matrixPath, out, maxImages: 3, maxVideos: null, step: null, supersede: null, abandon: null, fixtures: null });
    return { code, lines };
  } finally {
    log.mock.restore();
  }
}

describe("file judge in the executor", () => {
  it("passes a ratio row, measures k at A5 and uses it for the next rows' tier", async () => {
    const a5 = imageRow("A5", { methods: ["pixel"], expect: { ratio: [1824, 1024], tier: "1k" } }, { body: { size: "1824x1024" } });
    const a16 = imageRow("A16", { methods: ["pixel"], expect: { ratio: [16, 9], tier: "2k" } }, { body: { size: "2048x1152" } });
    const a17 = imageRow("A17", { methods: ["pixel"], expect: { ratio: [16, 9], tier: "4k" } }, { body: { size: "3840x2160" } });
    const run = await judgeRun([a5, a16, a17], { A5: { bytes: await solid(2234, 1254) }, A16: { bytes: await solid(2509, 1411) }, A17: { bytes: await solid(2509, 1411) } });
    assert.deepEqual(run.words("A5")?.filter((w) => /^(pass|grade-)/.test(w)).sort(), ["grade-match", "pass"]);
    assert.deepEqual(run.words("A16")?.filter((w) => /^(pass|grade-)/.test(w)).sort(), ["grade-match", "pass"]);
    assert.deepEqual(run.words("A17")?.filter((w) => /^(pass|grade-)/.test(w)), ["grade-down"], "a step down is no pass");
    const calibration = run.verdicts.find((v) => v.rowId === "A5").calibration;
    assert.ok(Math.abs(calibration.k - 1.2247) < 0.001 && calibration.drifted === false);
    assert.equal(run.result.stopped?.reason, "four-k-review"); assert.equal(run.result.stopped?.rowId, "A17");
    const saved = run.verdicts.find((v) => v.rowId === "A5").files[0].saved;
    assert.equal(saved, "results/A5-1.png");
    assert.ok(existsSync(path.join(run.dir, saved)));
    assert.ok(run.verdicts.find((v) => v.rowId === "A16").measures.ratio[0].e < 0.001);
  });

  it("calls a 4k row failed on a step down only when the row says so, and names rotations and misses without a pass", async () => {
    const down = imageRow("D1", { methods: ["pixel"], expect: { ratio: [16, 9], tier: "4k", downIsFailure: true } });
    const rot = imageRow("R1", { methods: ["pixel"], expect: { ratio: [9, 16], tier: "1k" } });
    const miss = imageRow("M1", { methods: ["pixel"], expect: { ratio: [1, 1] } });
    const run = await judgeRun([down, rot, miss], { D1: { bytes: await solid(2048, 1152) }, R1: { bytes: await solid(1024, 576) }, M1: { bytes: await solid(1024, 1536) } });
    assert.ok(run.words("D1")?.includes("fail") && run.words("D1")?.includes("grade-down") && !run.words("D1")?.includes("pass"));
    assert.ok(run.words("R1")?.includes("rotated") && !run.words("R1")?.includes("pass") && !run.words("R1")?.includes("fail"));
    assert.ok(run.words("M1")?.includes("mismatch") && !run.words("M1")?.includes("pass"));
  });

  it("keeps stopping on a drifted k after a restart until a person accepts it (2.2), and sends nothing meanwhile", async () => {
    const a5 = imageRow("A5", { methods: ["pixel"], expect: { ratio: [1824, 1024], tier: "1k" } }, { body: { size: "1824x1024" } });
    const a16 = imageRow("A16", { methods: ["pixel"], expect: { ratio: [16, 9], tier: "2k" } }, { body: { size: "2048x1152" } });
    const items = { A5: { bytes: await solid(2400, 1347) }, A16: { bytes: await solid(2509, 1411) } };
    const dir = freshDir();
    const first = await judgeRun([a5, a16], items, { dir });
    assert.ok(first.words("A5")?.includes("k-drift"));
    assert.equal(first.result.stopped?.reason, "k-drift");
    assert.equal(first.server.posts("A16").length, 0, "the grade rows after the calibration row are not sent");
    const again = await judgeRun([a5, a16], items, { dir });
    assert.equal(again.result.stopped?.reason, "k-drift", "a plain restart does not lift the stop");
    assert.equal(again.server.posts().length, 0);
    await assert.rejects(judgeRun([a5, a16], items, { dir, acceptK: "grok" }), /LIVE_CHECK_ACCEPT_K_NOT_DRIFTED/);
    const accepted = await judgeRun([a5, a16], items, { dir, acceptK: "gpt" });
    assert.equal(accepted.result.stopped, null);
    assert.equal(accepted.server.posts("A16").length, 1);
    assert.equal(readJsonl(path.join(dir, "verdicts.jsonl")).filter((v) => v.type === "k-ack").length, 1);
    const later = await judgeRun([a5, a16], items, { dir });
    assert.equal(later.result.stopped, null, "an accepted k stays accepted on later starts");
  });

  it("records the Grok B5 k without stopping or replacing the start value: the 16:9 nominal side is not specified", async () => {
    const b5 = imageRow("B5", { methods: ["pixel"], expect: { ratio: [16, 9], tier: "1k" } }, { lane: "grok", body: { size: "grok:16:9:1k" } });
    const b19 = imageRow("B19", { methods: ["pixel"], expect: { ratio: [16, 9], tier: "2k" } }, { lane: "grok" });
    const run = await judgeRun([b5, b19], { B5: { bytes: await solid(1280, 720) }, B19: { bytes: await solid(2048, 1152) } }, { group: "A" });
    assert.ok(!run.words("B5")?.includes("k-drift"));
    assert.equal(run.result.stopped, null);
    assert.equal(run.server.posts("B19").length, 1);
    const calibration = run.verdicts.find((v) => v.rowId === "B5").calibration;
    assert.ok(calibration.recordOnly === true && calibration.drifted === false);
    assert.equal(run.verdicts.find((v) => v.rowId === "B19").measures.images[0].tier, "2k", "B19 is graded with k = 1, not with the recorded 0.94");
  });

  it("stops at no cost when verdicts.jsonl is corrupt, and still writes the result line when the verdict file cannot be written", async () => {
    const a1 = imageRow("A1", { methods: ["pixel"], expect: { ratio: [1, 1] } });
    const items = { A1: { bytes: await solid(8, 8) } };
    const bad = freshDir();
    mkdirSync(bad, { recursive: true });
    writeFileSync(path.join(bad, "verdicts.jsonl"), "{broken\n");
    const { files, scenario } = scene(items);
    const server = await startFakeServer({ scenario, files });
    try {
      await assert.rejects(runMatrix({
        matrix: matrixOf([a1]), group: "A", origin: server.origin, limit: { image: 5, video: 0 }, ledgerPath: path.join(bad, "ledger.jsonl"), fixturesDir: bad,
        wait: async () => {}, followAttempts: { image: 3, video: 3 }, judge: createFileJudge({ outDir: bad }),
      }), /LIVE_CHECK_LEDGER_CORRUPT_LINE_1/);
      assert.equal(server.posts().length, 0, "nothing was sent");
    } finally {
      await server.close();
    }
    if (process.getuid?.() === 0) return; // a read-only file does not stop root
    const locked = freshDir();
    mkdirSync(locked, { recursive: true });
    writeFileSync(path.join(locked, "verdicts.jsonl"), "");
    chmodSync(path.join(locked, "verdicts.jsonl"), 0o444);
    const run = await judgeRun([a1], items, { dir: locked });
    assert.deepEqual(run.words("A1")?.filter((w) => w.startsWith("judge-")), ["judge-pending"], "the paid row has its result line");
    assert.equal(run.server.posts().length, 1);
  });

  it("makes a row whose server reported nothing wait for its dependents instead of skipping them for good", async () => {
    const first = imageRow("A36", { methods: ["alpha", "echo"], echo: ["render.background"], expect: { alpha: "transparent" } }, { body: { backgroundPreset: "transparent" } });
    const second = imageRow("A37", { methods: ["pixel"], expect: { ratio: [1, 1] } }, { requires: [{ id: "A36", verdict: ["pass"] }] });
    const transparent = await drawn(40, 40, (x) => [30, 30, 30, x < 20 ? 0 : 255]);
    const dir = freshDir();
    const noEcho = await judgeRun([first, second], { A36: { bytes: transparent }, A37: { bytes: await solid(8, 8) } }, { dir });
    assert.ok(noEcho.words("A36")?.includes("accepted-only"));
    assert.equal(noEcho.result.skipped.A37, "skipped-waiting");
    const skipLine = readJsonl(path.join(dir, "ledger.jsonl")).find((e) => e.phase === "skip" && e.rowId === "A37");
    assert.equal(skipLine.final, false);
  });

  it("leaves a result with 0~5% transparent pixels open instead of failing it", async () => {
    const corner = await drawn(40, 40, (x, y) => [30, 30, 30, x < 4 && y < 4 ? 0 : 255]); // 1% transparent
    const wantsAlpha = imageRow("P1", { methods: ["alpha"], expect: { alpha: "transparent" } });
    const wantsOpaque = imageRow("P2", { methods: ["alpha"], expect: { alpha: "opaque" } });
    const run = await judgeRun([wantsAlpha, wantsOpaque], { P1: { bytes: corner }, P2: { bytes: corner } });
    for (const id of ["P1", "P2"]) {
      assert.ok(run.words(id)?.includes("alpha-partial") && !run.words(id)?.includes("fail") && !run.words(id)?.includes("pass"), id);
    }
  });

  it("does not follow a redirect when it downloads a result", async () => {
    let hits = 0;
    const elsewhere = http.createServer((_req, res) => { hits += 1; res.end("x"); });
    await new Promise<void>((resolve) => elsewhere.listen(0, "127.0.0.1", resolve));
    const target = `http://127.0.0.1:${(elsewhere.address() as { port: number }).port}/stolen.png`;
    const origin = http.createServer((_req, res) => { res.writeHead(302, { location: target }).end(); });
    await new Promise<void>((resolve) => origin.listen(0, "127.0.0.1", resolve));
    try {
      const base = `http://127.0.0.1:${(origin.address() as { port: number }).port}`;
      await assert.rejects(fetchResultFiles({ fetchImpl: fetch, origin: base, names: ["a.png"], dir: freshDir(), rowId: "R" }));
      assert.equal(hits, 0, "the redirect target was never requested");
    } finally {
      await new Promise((resolve) => origin.close(resolve));
      await new Promise((resolve) => elsewhere.close(resolve));
    }
  });

  it("judges alpha, signature and red against what the row expects; an echo the server does not report leaves accepted-only", async () => {
    const transparent = await drawn(40, 40, (x) => [30, 30, 30, x < 20 ? 0 : 255]);
    const alpha = imageRow("A36", { methods: ["alpha", "signature", "echo"], echo: ["render.background"], expect: { alpha: "transparent", signature: "png" } }, { body: { backgroundPreset: "transparent" } });
    const alphaNoEcho = imageRow("A36b", { methods: ["alpha", "signature", "echo"], echo: ["render.background"], expect: { alpha: "transparent", signature: "png" } }, { body: { backgroundPreset: "transparent" } });
    const opaque = imageRow("A36c", { methods: ["alpha", "signature"], expect: { alpha: "transparent", signature: "png" } });
    const jpegWrong = imageRow("A27", { methods: ["signature"], expect: { signature: "webp" } });
    const red = imageRow("A47", { methods: ["refusal", "red"], expect: { red: true } });
    const blue = imageRow("A48", { methods: ["refusal", "red"], expect: { red: true } });
    const echoMeta = { echo: { render: { background: "transparent" } } };
    const run = await judgeRun([alpha, alphaNoEcho, opaque, jpegWrong, red, blue], {
      A36: { bytes: transparent, meta: echoMeta }, A36b: { bytes: transparent }, A36c: { bytes: await solid(40, 40) }, A27: { bytes: await solid(8, 8, [1, 2, 3], "jpeg"), ext: "jpg" },
      A47: { bytes: await solid(30, 30, [230, 10, 10]) }, A48: { bytes: await solid(30, 30, [10, 30, 230]) },
    });
    assert.ok(run.words("A36")?.includes("pass") && !run.words("A36")?.includes("accepted-only"));
    assert.ok(run.words("A36b")?.includes("accepted-only") && !run.words("A36b")?.includes("pass"), "no echo: accepted, not applied-confirmed");
    assert.ok(run.words("A36c")?.includes("fail") && run.words("A36c")?.includes("alpha-opaque"));
    assert.ok(run.words("A27")?.includes("fail"));
    assert.ok(run.words("A47")?.includes("pass"));
    assert.ok(run.words("A48")?.includes("fail"));
  });

  it("compares an echo with what the row requested, and with the row's own expectation when it has one", async () => {
    const quality = imageRow("A32", { methods: ["echo"], echo: ["render.quality", "render.usage"], expect: {} }, { body: { quality: "medium" } });
    const effort = imageRow("A29", { methods: ["echo"], echo: ["planner.reasoning.effort"], expect: { "planner.reasoning.effort": "low" } });
    const search = imageRow("A34", { methods: ["echo"], echo: ["planner.web_search_call"], expect: { "planner.web_search_call": ">=1" } });
    const wrong = imageRow("A33", { methods: ["echo"], echo: ["render.quality"], expect: {} }, { body: { quality: "high" } });
    const run = await judgeRun([quality, effort, search, wrong], {
      A32: { bytes: await solid(8, 8), meta: { echo: { render: { quality: "medium", usage: { total_tokens: 99 } } } } },
      A29: { bytes: await solid(8, 8), meta: { echo: { planner: { reasoning: { effort: "high" } } } } },
      A34: { bytes: await solid(8, 8), meta: { echo: { planner: { web_search_call: [{ id: "ws" }, { id: "ws2" }] } } } },
      A33: { bytes: await solid(8, 8), meta: { echo: { render: { quality: "low" } } } },
    });
    assert.ok(run.words("A32")?.includes("pass"));
    assert.deepEqual(run.verdicts.find((v) => v.rowId === "A32").measures.echo["render.usage"], { total_tokens: 99 });
    assert.ok(run.words("A29")?.includes("fail"), "an explicit expectation that the upstream contradicts fails");
    assert.ok(run.words("A34")?.includes("pass"));
    assert.ok(run.words("A33")?.includes("echo-mismatch") && !run.words("A33")?.includes("pass") && !run.words("A33")?.includes("fail"), "a request/echo difference is reported, not a verdict");
  });

  it("checks reference parts and the result count only when the server reports them", async () => {
    const parts = imageRow("A39", { methods: ["refusal", "parts", "colorBins"], expect: { parts: 5 } });
    const partsOff = imageRow("A40", { methods: ["refusal", "parts"], expect: { parts: 8 } });
    const partsBad = imageRow("A41", { methods: ["refusal", "parts"], expect: { parts: 8 } });
    const multi = imageRow("A35", { methods: ["count", "pixel", "log"], expect: { count: 3, plannerPrompts: 3 } });
    const run = await judgeRun([parts, partsOff, partsBad, multi], {
      A39: { bytes: await solid(8, 8), meta: { renderParts: 5 } }, A40: { bytes: await solid(8, 8) }, A41: { bytes: await solid(8, 8), meta: { renderParts: 5 } },
      A35: { bytes: [await solid(8, 8), await solid(8, 8), await solid(8, 8)], meta: { plannerPrompts: 3 } },
    });
    assert.ok(run.words("A39")?.includes("pass"));
    assert.ok(run.words("A40")?.includes("accepted-only") && !run.words("A40")?.includes("pass"));
    assert.ok(run.words("A41")?.includes("fail"));
    assert.ok(run.words("A35")?.includes("pass"), "three files, three planner prompts, pixel noted");
    assert.equal(run.verdicts.find((v) => v.rowId === "A35").files.length, 3);
  });

  it("holds a row as judge-pending, with the cause on the verdict line, when its file cannot be read, and its dependents wait", async () => {
    const first = imageRow("J1", { methods: ["pixel"], expect: { ratio: [1, 1] } });
    const second = imageRow("J2", { methods: ["pixel"], expect: { ratio: [1, 1] } }, { requires: [{ id: "J1", verdict: ["pass"] }] });
    const { scenario } = scene({ J1: { bytes: await solid(8, 8) } });
    const server = await startFakeServer({ scenario, files: {} }); // the job names a file the server does not have
    const dir = freshDir();
    try {
      const result = await runMatrix({
        matrix: matrixOf([first, second]), group: "A", origin: server.origin, limit: { image: 20, video: 20 }, ledgerPath: path.join(dir, "ledger.jsonl"), fixturesDir: dir,
        wait: async () => {}, followAttempts: { image: 3, video: 3 }, judge: createFileJudge({ outDir: dir }),
      });
      assert.equal(result.skipped.J2, "skipped-waiting");
      const line = readJsonl(path.join(dir, "verdicts.jsonl")).find((v) => v.rowId === "J1");
      assert.deepEqual(line.verdicts, ["judge-pending"]);
      assert.match(line.error, /LIVE_CHECK_RESULT_FETCH_FAILED: 404/);
    } finally {
      await server.close();
    }
  });

  it("judges a video with the injected probe, defers it without ffprobe, and never sends a second POST", async () => {
    const expect = { aspect: "1:1", durationSec: 1, shortSide: 480 };
    const videoRow = (id: string) => row(id, { group: "C", endpoint: "/api/video/generate", costUnit: "video", lane: "grok-video", judge: { methods: ["video"], expect }, body: { testTag: id, async: true } });
    const probes: Record<string, any> = {
      V1: { width: 480, height: 480, duration: 1.2, hasAudio: false },
      V2: { width: 720, height: 720, duration: 1.2, hasAudio: false },
    };
    let current = "";
    const judgeOptions = {
      probeVideo: async (file: string) => {
        current = path.basename(file, ".mp4").replace(/-1$/, "");
        if (current === "V3") throw Object.assign(Error("LIVE_CHECK_TOOL_MISSING: ffprobe"), { code: "LIVE_CHECK_TOOL_MISSING" });
        return probes[current];
      },
    };
    const items = { V1: { video: true }, V2: { video: true }, V3: { video: true } };
    const run = await judgeRun([videoRow("V1"), videoRow("V2"), videoRow("V3")], items, { group: "C", judgeOptions });
    assert.ok(run.words("V1")?.includes("pass"));
    assert.ok(run.words("V2")?.includes("video-shortSide-mismatch") && !run.words("V2")?.includes("pass"));
    assert.deepEqual(run.words("V3")?.filter((w) => w.startsWith("judge-") || w.startsWith("video-")), ["judge-pending", "video-judge-deferred"]);
    assert.equal(run.server.posts().length, 3);
    assert.equal(run.verdicts.find((v) => v.rowId === "V1").measures.video.width, 480);
  });

  it("runs through matrixMain: the executor judges with files and writes review.html next to the ledger", async () => {
    const a1 = imageRow("A1", { methods: ["pixel"], expect: { ratio: [1, 1], tier: "1k" } }, { body: { size: "1024x1024" } });
    const { files, scenario } = scene({ A1: { bytes: await solid(1254, 1254) } });
    const server = await startFakeServer({ scenario, files });
    const out = freshDir();
    const matrixPath = path.join(out, "m.json");
    try {
      mkdirSync(out, { recursive: true });
      writeFileSync(matrixPath, JSON.stringify(matrixOf([a1])));
      const { code, lines } = await mainRun(server.origin, matrixPath, out);
      assert.equal(code, 0);
      const dir = path.join(out, "m");
      const html = readFileSync(path.join(dir, "review.html"), "utf8");
      assert.match(html, /results\/A1-1\.png/);
      assert.ok(readJsonl(path.join(dir, "verdicts.jsonl"))[0].verdicts.includes("pass"));
      const summary = JSON.parse(lines.find((line) => line.startsWith("{")) ?? "null");
      assert.deepEqual({ sent: summary?.sent, ledger: summary?.ledger }, { sent: 1, ledger: path.join(dir, "ledger.jsonl") });
      assert.ok(lines.some((line) => line.includes(path.join(dir, "review.html"))), "the person is told where the review page is");
    } finally {
      await server.close();
    }
  });

  it("prints the run summary and the stop message even when review.html cannot be written", async () => {
    const a1 = imageRow("A1", { methods: ["pixel"], expect: { ratio: [1, 1] } });
    const { files, scenario } = scene({ A1: { bytes: await solid(8, 8) } });
    const server = await startFakeServer({ scenario, files });
    const out = freshDir();
    const matrixPath = path.join(out, "m.json");
    try {
      mkdirSync(path.join(out, "m", "review.html"), { recursive: true }); // a directory where the page should go
      writeFileSync(matrixPath, JSON.stringify(matrixOf([a1])));
      const { code, lines } = await mainRun(server.origin, matrixPath, out);
      assert.equal(code, 0);
      assert.ok(lines.some((line) => line.startsWith('{"group":"A"')), "the JSON summary line is printed");
      assert.ok(lines.some((line) => line.startsWith("확인 페이지를 만들지 못했다")));
    } finally {
      await server.close();
    }
  });
});
