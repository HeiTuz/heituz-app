import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import sharp from "sharp";
import { engineFixture, type EngineFixture } from "./_engineFixture.ts";
import type { StepDriver } from "../lib/engine/core.ts";
import type { SubmitOutcome } from "../lib/engine/submit.ts";
import { readImageDimensions, readImageDimensionsFromFile } from "../lib/imageDimensions.ts";
import { listHistoryRows } from "../lib/historyList.ts";

/**
 * The pixels a result really has are measured from its bytes when it is stored and read back from the sidecar; the
 * requested `size` keeps meaning what was asked. The provider here returns a picture of another size than requested.
 */

const background = { r: 33, g: 104, b: 176 };
const blank = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background } });

test("the header reader knows PNG, JPEG, lossy and lossless WebP", async () => {
  assert.deepEqual(readImageDimensions(await blank(7, 5).png().toBuffer()), { width: 7, height: 5 });
  assert.deepEqual(readImageDimensions(await blank(33, 17).jpeg().toBuffer()), { width: 33, height: 17 });
  assert.deepEqual(readImageDimensions(await blank(41, 19).webp().toBuffer()), { width: 41, height: 19 });
  assert.deepEqual(readImageDimensions(await blank(23, 29).webp({ lossless: true }).toBuffer()), { width: 23, height: 29 });
  assert.equal(readImageDimensions(Buffer.from("not an image at all, just text")), null);
  assert.equal(readImageDimensions((await blank(7, 5).png().toBuffer()).subarray(0, 20)), null, "a cut-short header is not guessed at");
});

test("a JPEG with a large metadata segment before the frame header is still measured", async () => {
  const jpeg = await blank(64, 48).jpeg().withExif({ IFD0: { Copyright: "x".repeat(20000) } }).toBuffer();
  assert.deepEqual(readImageDimensions(jpeg), { width: 64, height: 48 });
});

const fixtures: EngineFixture[] = [];
after(async () => { for (const fx of fixtures) await fx.close(); });

type Created = Extract<SubmitOutcome, { kind: "created" }>;

test("a result of another size than requested is stored and listed with its real width and height", async () => {
  const fx = await engineFixture();
  fixtures.push(fx);
  const sess = fx.session();
  const outcome = await fx.modules.submit.submitNodeRun({
    ctx: fx.ctx, core: fx.core, requestId: "req-dims",
    body: { prompt: "a quiet harbour", provider: "oauth", model: "gpt-6-luna", size: "1024x1024", quality: "low" },
    graph: { sessionId: sess.sessionId, graphVersion: sess.graphVersion, targets: [sess.nodeId], mode: "node", reuse: "never" },
  });
  assert.equal(outcome.kind, "created");
  const created = outcome as Created;
  const returned = await blank(30, 20).png().toBuffer();
  const driver: StepDriver = { dispatch: async () => ({
    b64: returned.toString("base64"), ext: "png", meta: { prompt: "a quiet harbour", provider: "oauth", size: "1024x1024", options: { size: "1024x1024" } },
  }) };
  const result = await fx.core.drive({ attemptId: created.attempt!.id, driver, signal: new AbortController().signal, isCanceled: () => false, generatedDir: fx.generatedDir });
  assert.equal(result.state, "succeeded");
  const filename = fx.modules.ledger.getAttempt(fx.core.db, created.attempt!.id)!.resultFilename!;

  const sidecar = JSON.parse(await readFile(join(fx.generatedDir, `${filename}.json`), "utf-8")) as Record<string, unknown>;
  assert.equal(sidecar.width, 30);
  assert.equal(sidecar.height, 20);
  assert.equal(sidecar.size, "1024x1024", "the requested size keeps its meaning");

  const row = (await listHistoryRows(fx.generatedDir)).find((entry) => entry.filename === filename);
  assert.ok(row);
  assert.equal("width" in row ? row.width : undefined, 30);
  assert.equal("height" in row ? row.height : undefined, 20);
  assert.equal(row.size, "1024x1024");
});

test("an older result whose sidecar has no width or height is measured when listed, and its files stay untouched", async () => {
  const dir = await mkdtemp(join(tmpdir(), "imggen2-dims-"));
  try {
    const image = await blank(50, 40).png().toBuffer();
    const sidecar = JSON.stringify({ prompt: "old", size: "1024x1024", createdAt: 1 });
    await writeFile(join(dir, "n_old.png"), image);
    await writeFile(join(dir, "n_old.png.json"), sidecar);
    const rows = await listHistoryRows(dir);
    const row = rows.find((entry) => entry.filename === "n_old.png");
    assert.ok(row && "width" in row);
    assert.equal(row.width, 50);
    assert.equal(row.height, 40);
    assert.equal(row.size, "1024x1024");
    assert.equal(await readFile(join(dir, "n_old.png.json"), "utf-8"), sidecar, "the sidecar was not rewritten");
    assert.equal(await readImageDimensionsFromFile(join(dir, "missing.png")), null);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
