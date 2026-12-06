import { after, afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import sharp from "sharp";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type test from "node:test";

const TEST_DIR = await mkdtemp(join(tmpdir(), "imggen2-segment-edit-"));
process.env.IMGGEN2_CONFIG_DIR = TEST_DIR;
process.env.IMGGEN2_DB_PATH = join(TEST_DIR, "sessions.db");

const { config } = await import("../config.js");
const { registerEditRoutes } = await import("../routes/edit.ts");
const { _resetForTest: resetEventBus } = await import("../lib/eventBus.js");
const { _resetForTests: resetInflight } = await import("../lib/inflight.js");
const { selectionSizeFor } = await import("../lib/engine/classic/selectionEdit.ts");
const { getRunCore } = await import("../lib/engine/service.js");
const { getRunByRequestId, listAttempts } = await import("../lib/engine/ledger.js");
const { recoverCommit } = await import("../lib/engine/resultCommit.ts");
const { gptImageSizeProblem } = await import("../lib/gptImageSize.ts");
const db = await import("../lib/db.js");
const { configureLogger } = await import("../lib/logger.ts");
configureLogger({ level: "silent" });
const { SEGMENT_EDGE_PIXELS } = await import("../shared/segments/selection.ts");
const { seedSegments } = await import("./_segmentSeed.ts");
const { texturedRgb } = await import("./_segmentTexture.ts");

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; resetEventBus(); resetInflight(); });
after(async () => { db.closeDb(); await rm(TEST_DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });

const W = 400, H = 300, RECT = { x: 150, y: 100, width: 80, height: 60 };
const ORIGINAL = texturedRgb(W, H, 41);
const png = (image: { width: number; height: number; data: Buffer }) => sharp(image.data, { raw: { width: image.width, height: image.height, channels: 3 } }).png().toBuffer();
const rawOf = async (buffer: Buffer) => sharp(buffer).removeAlpha().raw().toBuffer();

interface Seen { url: string; body: any }
const sseResponse = (b64: string) => new Response([
  { type: "response.output_item.done", item: { type: "image_generation_call", result: b64, revised_prompt: "r" } },
  { type: "response.completed", response: { usage: { total_tokens: 3 } } },
].map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), { status: 200, headers: { "Content-Type": "text/event-stream; charset=utf-8" } });

/** The data URLs a request body carries, in order. */
const dataUrls = (value: unknown): string[] => typeof value === "string" ? (value.startsWith("data:image/") ? [value] : [])
  : Array.isArray(value) ? value.flatMap(dataUrls) : value && typeof value === "object" ? Object.values(value).flatMap(dataUrls) : [];

async function setup(t: test.TestContext, options: { provider: "api" | "grok-api"; result: Buffer; features?: Record<string, unknown>; segments?: any[]; source?: Buffer }) {
  const original = ORIGINAL;
  const source = options.source ?? await png(original);
  const seed = await seedSegments(t, { source, frame: { width: W, height: H }, sourceSize: { width: W, height: H },
    segments: options.segments ?? [{ index: 0, name: "cat", ...RECT }, { index: 1, name: "tree", x: 10, y: 10, width: 30, height: 30 }, { index: 2, name: "lost", x: 0, y: 0, width: 5, height: 5, place: null },
      { index: 3, name: "ghost", x: 20, y: 200, width: 20, height: 20, alpha: 0 }] });
  const seen: Seen[] = [];
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith("http://127.0.0.1:")) return originalFetch(url, init);
    const body = JSON.parse(String(init?.body));
    seen.push({ url: String(url), body });
    return options.provider === "api" ? sseResponse(options.result.toString("base64")) : Response.json({ data: [{ b64_json: options.result.toString("base64") }] });
  };
  const app = express();
  app.use(express.json({ limit: "12mb" }));
  registerEditRoutes(app, { rootDir: seed.root, apiKey: "sk-test", xaiApiKey: "xai-test", kieApiKey: "kie-test", packageVersion: "test",
    config: { ...config, features: { ...config.features, ...options.features }, imageLane: { ...config.imageLane, grokB64: true },
      storage: { ...config.storage, generatedDir: seed.root }, log: { ...config.log, level: "silent" } } } as never);
  const server = await new Promise<import("node:http").Server>((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const port = (server.address() as import("node:net").AddressInfo).port;
  let n = 0;
  const post = async (body: Record<string, unknown>) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/edit`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "make the cat blue", provider: options.provider, quality: "low", requestId: `seg-edit-${Date.now()}-${n += 1}-${Math.random().toString(36).slice(2, 8)}`, ...body }) });
    return { status: res.status, body: await res.json() as any };
  };
  const library = async () => (await readdir(seed.root)).filter((name) => !/^(source|plain|big)\.png$|^segments$|^\.trash$|thumb/.test(name));
  return { original, seed, seen, post, library };
}
const selection = (over: Record<string, unknown> = {}) => ({ source: "source.png", indexes: [0], invert: false, edge: "normal", ...over });

/** Every pixel farther than `reach` from the chosen rectangle equals the original; the rectangle itself equals the provider's picture. */
function assertBlend(saved: Buffer, original: Buffer, provider: Buffer, edge: "narrow" | "normal" | "wide") {
  const { grow, feather } = SEGMENT_EDGE_PIXELS[edge], reach = grow + feather + 1;
  let outside = 0;
  for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) {
    const dx = Math.max(RECT.x - x, 0, x - (RECT.x + RECT.width - 1)), dy = Math.max(RECT.y - y, 0, y - (RECT.y + RECT.height - 1)), i = (y * W + x) * 3;
    if (Math.max(dx, dy) >= reach) { outside += 1; assert.ok(saved.subarray(i, i + 3).equals(original.subarray(i, i + 3)), `outside ${x},${y}`); }
    if (dx === 0 && dy === 0) assert.ok(saved.subarray(i, i + 3).equals(provider.subarray(i, i + 3)), `inside ${x},${y}`);
  }
  assert.ok(outside > 10_000);
}

describe("POST /api/edit with a selection", () => {
  it("GPT lane: the server sends its own source and a binary edit mask, keeps the prompt, and blends the answer back", async (t) => {
    const provider = await png(texturedRgb(W, H, 42));
    const f = await setup(t, { provider: "api", result: provider });
    const res = await f.post({ selection: selection({ edge: "narrow" }), size: "256x256" });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(f.seen.length, 1);
    const urls = dataUrls(f.seen[0]!.body);
    assert.equal(urls.length, 2, "the source and the mask guide");
    const mask = Buffer.from(urls[1]!.split(",")[1]!, "base64"), maskInfo = await sharp(mask).metadata();
    assert.deepEqual([maskInfo.width, maskInfo.height, maskInfo.hasAlpha], [W, H, true]);
    const alpha = await sharp(mask).ensureAlpha().extractChannel("alpha").raw().toBuffer();
    assert.deepEqual(new Set(alpha), new Set([0, 255]));
    assert.equal(alpha[130 * W + 190], 0);
    assert.equal(alpha[5 * W + 5], 255);
    const text = JSON.stringify(f.seen[0]!.body);
    assert.ok(text.includes("make the cat blue"));
    assert.ok(!text.includes("cat\"") && !/"tree"|\btree\b/.test(text), "no region name is added to the prompt");
    const size = JSON.stringify(f.seen[0]!.body).match(/"size":"([^"]+)"/)?.[1];
    assert.ok(size && gptImageSizeProblem(size) === null && size !== "256x256", `size ${size}`);
    const [file] = await f.library();
    assert.ok(file);
    assertBlend(await rawOf(await readFile(join(f.seed.root, file))), f.original.data, await rawOf(provider), "narrow");
    const sidecar = JSON.parse(await readFile(join(f.seed.root, `${file}.json`), "utf8"));
    assert.equal(sidecar.maskOutsidePreserved, true);
    assert.deepEqual([sidecar.selection.indexes, sidecar.selection.names, sidecar.selection.mode, sidecar.selection.edge], [[0], ["cat"], "mask", "narrow"]);
    assert.deepEqual([res.body.selection.mode, res.body.selection.names, res.body.filename], ["mask", ["cat"], file]);
    assert.equal(typeof res.body.selection.editedFraction, "number");
    assert.ok(res.body.selection.alignment && "doubtful" in res.body.selection.alignment);
    assert.deepEqual(await rawOf(Buffer.from(res.body.image.split(",")[1], "base64")), await rawOf(await readFile(join(f.seed.root, file))));
  });

  it("a lane without masks (Grok API) gets no mask and the answer is blended all the same", async (t) => {
    const provider = await png(texturedRgb(W, H, 43));
    const f = await setup(t, { provider: "grok-api", result: provider });
    const res = await f.post({ selection: selection(), model: "grok-imagine-image-2.0" });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.selection.mode, "composite");
    assert.equal(f.seen.length, 1);
    const body = f.seen[0]!.body;
    assert.ok(!JSON.stringify(Object.keys(body)).includes("mask"));
    assert.deepEqual([body.aspect_ratio, body.resolution], ["auto", undefined], "no ratio or resolution is forced on the picture");
    const sent = dataUrls(body);
    assert.equal(sent.length, 1, "only the source");
    assert.deepEqual(await rawOf(Buffer.from(sent[0]!.split(",")[1]!, "base64")), f.original.data, "the source is the library file's pixels");
    const [file] = await f.library();
    assertBlend(await rawOf(await readFile(join(f.seed.root, file!))), f.original.data, await rawOf(provider), "normal");
  });

  it("the blend does not depend on the preserveOutsideMask switch", async (t) => {
    const provider = await png(texturedRgb(W, H, 44));
    const f = await setup(t, { provider: "api", result: provider, features: { preserveOutsideMask: false } });
    assert.equal((await f.post({ selection: selection({ edge: "wide" }) })).status, 200);
    const [file] = await f.library();
    assertBlend(await rawOf(await readFile(join(f.seed.root, file!))), f.original.data, await rawOf(provider), "wide");
  });

  it("a result in another shape is placed by comparing the kept area, and the answer says how", async (t) => {
    const edited = texturedRgb(W, H, 45);
    for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) if (x < RECT.x - 30 || x >= RECT.x + RECT.width + 30 || y < RECT.y - 30 || y >= RECT.y + RECT.height + 30) {
      ORIGINAL.data.copy(edited.data, (y * W + x) * 3, (y * W + x) * 3, (y * W + x) * 3 + 3);
    }
    // The provider answered with a square: the picture with a 50 px bar above and below (edge pixels continued).
    const square = await sharp(await png(edited)).extend({ top: 50, bottom: 50, extendWith: "copy" }).png().toBuffer();
    const f = await setup(t, { provider: "api", result: square });
    const res = await f.post({ selection: selection({ edge: "narrow" }) });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual([res.body.selection.alignment.searched, res.body.selection.alignment.mapping, res.body.selection.alignment.doubtful], [true, "cover", false]);
    const [file] = await f.library();
    assertBlend(await rawOf(await readFile(join(f.seed.root, file!))), f.original.data, await rawOf(await png(edited)), "narrow");
  });

  it("every refusal comes before the provider: nothing is sent and nothing is stored", async (t) => {
    const f = await setup(t, { provider: "api", result: await png(texturedRgb(W, H, 46)) });
    const cases: Array<[string, Record<string, unknown>, number, string]> = [
      ["unknown cut-out", { selection: selection({ indexes: [9] }) }, 404, "SEGMENT_NOT_FOUND"],
      ["cut-out without a position", { selection: selection({ indexes: [0, 2] }) }, 409, "SEGMENT_NOT_PLACED"],
      ["no cut-out", { selection: selection({ indexes: [] }) }, 400, "SELECTION_INVALID"],
      ["unknown key", { selection: { ...selection(), mask: "x" } }, 400, "SELECTION_INVALID"],
      ["bad edge", { selection: selection({ edge: "huge" }) }, 400, "SELECTION_INVALID"],
      ["not an object", { selection: "all" }, 400, "SELECTION_INVALID"],
      ["image beside a selection", { selection: selection(), image: "AAAA" }, 400, "SELECTION_WITH_IMAGE"],
      ["mask beside a selection", { selection: selection(), mask: "AAAA" }, 400, "SELECTION_WITH_IMAGE"],
      ["source outside the library", { selection: selection({ source: "../other.png" }) }, 400, "SELECTION_SOURCE_INVALID"],
      ["a cut-out as the source", { selection: selection({ source: "segments/x/0.png" }) }, 400, "SELECTION_SOURCE_INVALID"],
      ["missing source", { selection: selection({ source: "gone.png" }) }, 404, "SELECTION_SOURCE_NOT_FOUND"],
      ["a cut-out that covers nothing", { selection: selection({ indexes: [3] }) }, 400, "SELECTION_EMPTY"],
      ["a picture with no cut-outs yet", { selection: selection({ source: "plain.png" }) }, 404, "SEGMENT_NOT_FOUND"],
      ["a picture above the blend limit", { selection: selection({ source: "big.png" }) }, 400, "SELECTION_SOURCE_TOO_LARGE"],
      // The bin and the cut-out folder, spelled around a check on the first part of the text (the library's disk ignores case).
      ...[".trash/old.png", "./.trash/old.png", ".//.trash/old.png", ".TRASH/old.png", "./segments/x/0.png", "SEGMENTS/x/0.png"]
        .map((source): [string, Record<string, unknown>, number, string] => [`source ${source}`, { selection: selection({ source }) }, 400, "SELECTION_SOURCE_INVALID"]),
    ];
    await mkdir(join(f.seed.root, ".trash"), { recursive: true });
    await writeFile(join(f.seed.root, ".trash", "old.png"), f.seed.source);
    await writeFile(join(f.seed.root, "plain.png"), await sharp({ create: { width: 40, height: 30, channels: 3, background: "#335577" } }).png().toBuffer());
    await sharp({ create: { width: 4097, height: 4096, channels: 3, background: "#335577" } }).png().toFile(join(f.seed.root, "big.png"));
    for (const [label, body, status, code] of cases) {
      const res = await f.post(body);
      assert.deepEqual([res.status, res.body.code], [status, code], label);
    }
    const noPrompt = await f.post({ selection: selection(), prompt: "" });
    assert.deepEqual([noPrompt.status, noPrompt.body.error], [400, "Prompt and image are required"]);
    assert.equal(f.seen.length, 0);
    assert.deepEqual(await f.library(), []);
  });

  it("lanes that cannot edit keep their refusals; a selection on them is refused as a selection", async (t) => {
    const f = await setup(t, { provider: "api", result: await png(texturedRgb(W, H, 47)) });
    const fal = await f.post({ selection: selection(), provider: "fal" });
    assert.deepEqual([fal.status, fal.body.code], [400, "FAL_SURFACE_UNSUPPORTED"]);
    const refused = await f.post({ selection: selection(), provider: "nai" });
    assert.deepEqual([refused.status, refused.body.code], [400, "SELECTION_LANE_UNSUPPORTED"]);
    const nai = await f.post({ provider: "nai", image: "AAAA" });
    assert.deepEqual([nai.status, nai.body.code], [400, "NAI_EDIT_UNSUPPORTED"], "an ordinary edit keeps its refusal");
    assert.equal(f.seen.length, 0);
  });

  it("a blend that fails refuses the result: the library gets nothing and the provider's bytes stay in the recovery folder", async (t) => {
    const f = await setup(t, { provider: "api", result: Buffer.from("this is not an image, but the provider charged for it") });
    const res = await f.post({ selection: selection() });
    assert.deepEqual([res.status, res.body.code], [502, "SELECTION_COMPOSITE_FAILED"]);
    assert.equal(f.seen.length, 1);
    assert.deepEqual(await f.library(), []);
    const kept = await readdir(config.storage.recoveryDir, { recursive: true });
    const metaFile = kept.map(String).find((name) => name.endsWith("0.meta.json"));
    assert.ok(metaFile, `recovery folder: ${kept.join(",")}`);
    assert.equal(JSON.parse(await readFile(join(config.storage.recoveryDir, metaFile), "utf8")).selectionPending, true, "marked as not yet blended");
    // The two halves together: what the route kept is what the recovery pass refuses to publish.
    const core = getRunCore();
    const [attempt] = listAttempts(core.db, { runId: getRunByRequestId(core.db, res.body.requestId)!.id });
    const recovered = await recoverCommit(core.db, attempt!, { recoveryDir: config.storage.recoveryDir, generatedDir: f.seed.root });
    assert.equal(recovered.kind, "no-evidence");
    assert.deepEqual(await f.library(), [], "recovery published nothing");
  });

  it("a provider that answers in JPEG still gets a lossless PNG: the original's own pixels stay byte for byte", async (t) => {
    const jpeg = await sharp(texturedRgb(W, H, 48).data, { raw: { width: W, height: H, channels: 3 } }).jpeg({ quality: 90, chromaSubsampling: "4:2:0" }).toBuffer();
    const f = await setup(t, { provider: "grok-api", result: jpeg });
    const res = await f.post({ selection: selection({ edge: "narrow" }), model: "grok-imagine-image-2.0" });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const [file] = await f.library();
    assert.ok(file!.endsWith(".png"), file);
    const saved = await readFile(join(f.seed.root, file!));
    assert.deepEqual([...saved.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
    assert.ok(res.body.image.startsWith("data:image/png;base64,"));
    assert.equal(JSON.parse(await readFile(join(f.seed.root, `${file}.json`), "utf8")).format, "png");
    assertBlend(await rawOf(saved), f.original.data, await rawOf(jpeg), "narrow");
  });

  it("a picture with transparent parts keeps them when the provider answers in JPEG or WebP", async (t) => {
    const rgba = Buffer.alloc(W * H * 4);
    for (let i = 0; i < W * H; i += 1) {
      ORIGINAL.data.copy(rgba, i * 4, i * 3, i * 3 + 3);
      rgba[i * 4 + 3] = i % W < 100 ? 0 : 255;
    }
    const source = await sharp(rgba, { raw: { width: W, height: H, channels: 4 } }).png().toBuffer();
    for (const [label, encode] of [["jpeg", (b: Buffer) => sharp(b).jpeg({ quality: 100 }).toBuffer()], ["webp", (b: Buffer) => sharp(b).webp({ quality: 100 }).toBuffer()]] as const) {
      const result = await encode(await png(texturedRgb(W, H, 49)));
      const f = await setup(t, { provider: "grok-api", result, source });
      const res = await f.post({ selection: selection({ edge: "narrow" }), model: "grok-imagine-image-2.0" });
      assert.equal(res.status, 200, `${label} ${JSON.stringify(res.body)}`);
      const [file] = await f.library();
      assert.ok(file!.endsWith(".png"), `${label} ${file}`);
      const saved = await sharp(await readFile(join(f.seed.root, file!))).ensureAlpha().raw().toBuffer();
      let transparent = 0, outside = 0;
      for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) {
        const i = (y * W + x) * 4, dx = Math.max(RECT.x - x, 0, x - (RECT.x + RECT.width - 1)), dy = Math.max(RECT.y - y, 0, y - (RECT.y + RECT.height - 1));
        if (Math.max(dx, dy) < SEGMENT_EDGE_PIXELS.narrow.grow + SEGMENT_EDGE_PIXELS.narrow.feather + 1) continue;
        outside += 1;
        assert.ok(saved.subarray(i, i + 4).equals(rgba.subarray(i, i + 4)), `${label} outside ${x},${y}`);
        if (x < 100) transparent += 1;
      }
      assert.ok(transparent > 10_000 && outside > 10_000, label);
    }
  });

  it("plans run one after another, and a request canceled while it waits is canceled without being planned", async (t) => {
    const f = await setup(t, { provider: "api", result: await png(texturedRgb(W, H, 50)) });
    const { planSelectionEdit } = await import("../lib/engine/classic/selectionEdit.ts");
    const plan = (signal?: AbortSignal) => planSelectionEdit(f.seed.root, selection({ edge: "narrow" }) as never, "api", "mask", ["segments", ".trash"], signal);
    const done: string[] = [];
    const abort = new AbortController();
    const first = plan().then((value) => { done.push("first"); return value; });
    const second = plan(abort.signal).then((value) => { done.push("second"); return value; });
    const third = plan().then((value) => { done.push("third"); return value; });
    abort.abort();
    await assert.rejects(second, (error: { code?: string }) => error.code === "GENERATION_CANCELED");
    assert.equal((await first).masks.width, W);
    assert.equal((await third).masks.height, H);
    assert.deepEqual(done, ["first", "third"]);
    const early = new AbortController();
    early.abort();
    await assert.rejects(plan(early.signal), (error: { code?: string }) => error.code === "GENERATION_CANCELED");
  });

  it("the size of a selection edit follows the picture, inside what the GPT lanes accept", () => {
    assert.equal(selectionSizeFor("grok-api", 1021, 767), "auto", "Grok follows the picture's own shape; a stated size would become the nearest aspect ratio it lists");
    assert.equal(selectionSizeFor("grok", 1080, 1350), "auto");
    assert.equal(selectionSizeFor("gemini-api", 1021, 767), "1021x767");
    assert.equal(selectionSizeFor("api", 1024, 768), "1024x768");
    for (const [w, h] of [[400, 300], [1021, 767], [5000, 4000], [300, 2000], [4000, 700]] as const) {
      const size = selectionSizeFor("oauth", w, h);
      assert.ok(size === "auto" || gptImageSizeProblem(size) === null, `${w}x${h} -> ${size}`);
    }
    assert.equal(selectionSizeFor("oauth", 4000, 700), "auto", "a ratio the lane cannot make");
    const [w, h] = selectionSizeFor("oauth", 400, 300).split("x").map(Number) as [number, number];
    assert.ok(Math.abs(w / h - 4 / 3) < 0.03);
  });
});
