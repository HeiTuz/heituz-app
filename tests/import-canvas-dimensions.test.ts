import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import sharp from "sharp";
import { createCanvasVersion, updateCanvasVersion } from "../lib/canvasVersionStore.ts";
import { createLocalImport } from "../lib/localImportStore.ts";
import type { RuntimeContext } from "../lib/runtimeContext.ts";
import { getPreviewWidth } from "../ui/src/lib/nodePreviewWidth.ts";

/** Imported files and canvas versions record the pixels they really have, like generated results do. */

const png = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: { r: 9, g: 80, b: 150 } } }).png().toBuffer();
const sidecarOf = async (dir: string, filename: string) =>
  JSON.parse(await readFile(join(dir, `${filename}.json`), "utf-8")) as Record<string, unknown>;

async function withContext(run: (ctx: RuntimeContext, dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "imggen2-dims-store-"));
  try {
    await run({ config: { storage: { generatedDir: dir } }, packageVersion: "test" } as RuntimeContext, dir);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

test("an imported image's sidecar holds its measured width and height", () => withContext(async (ctx, dir) => {
  const item = await createLocalImport(ctx, { buffer: await png(37, 21), originalFilename: "wide.png" });
  const sidecar = await sidecarOf(dir, item.filename);
  assert.equal(sidecar.width, 37);
  assert.equal(sidecar.height, 21);
  assert.equal(sidecar.kind, "imported");
}));

test("a canvas version's sidecar holds its measured width and height, also after an update", () => withContext(async (ctx, dir) => {
  const first = await createCanvasVersion(ctx, { buffer: await png(30, 50), sourceFilename: "src.png", prompt: "p" });
  const created = await sidecarOf(dir, first.filename);
  assert.equal(created.width, 30);
  assert.equal(created.height, 50);
  await updateCanvasVersion(ctx, first.filename, { buffer: await png(64, 16), sourceFilename: "src.png", prompt: "p" });
  const updated = await sidecarOf(dir, first.filename);
  assert.equal(updated.width, 64);
  assert.equal(updated.height, 16);
}));

test("bytes whose size cannot be read leave the sidecar without width and height", () => withContext(async (ctx, dir) => {
  const item = await createCanvasVersion(ctx, { buffer: Buffer.from("89504e470d0a1a0a", "hex"), sourceFilename: "src.png", prompt: "p" });
  const sidecar = await sidecarOf(dir, item.filename);
  assert.equal("width" in sidecar, false);
  assert.equal("height" in sidecar, false);
}));

test("the node preview follows the real pixels when the shown image has them, else the requested size", () => {
  const shown = "/generated/a.png";
  const real = (width: number, height: number, url = shown) => ({ url, width, height });
  assert.equal(getPreviewWidth({ size: "1024x1024", imageUrl: shown }), 240, "requested square");
  assert.equal(getPreviewWidth({ size: "1024x1024", imageUrl: shown, resultExecution: { result: real(1254, 836) } }), 360, "real 3:2 wins over the requested square");
  assert.equal(getPreviewWidth({ size: "1536x1024", imageUrl: shown, resultExecution: { result: real(1254, 1254) } }), 240, "real square wins over the requested 3:2");
  assert.equal(getPreviewWidth({ size: "1024x1024", imageUrl: shown, resultExecution: { result: real(2000, 500) } }), 420, "limits still apply");
  assert.equal(getPreviewWidth({ size: "1536x1024", imageUrl: shown, resultExecution: { result: { url: shown } } }), 360, "no real size: the request");
  assert.equal(getPreviewWidth({ size: "1536x1024", imageUrl: "/generated/b.png", resultExecution: { result: real(1254, 1254) } }), 360, "another image is shown: the stale size is not used");
  assert.equal(getPreviewWidth({ size: "auto" }), 240);
});

test("the done payload carries the measured size and the node data keeps only those two numbers", async () => {
  const run = await readFile("lib/engine/nodeRun.ts", "utf-8");
  assert.match(run, /readImageDimensions\(Buffer\.from\(b64, "base64"\)\)/);
  assert.match(run, /\.\.\.\(real \? \{ width: real\.width, height: real\.height \} : \{\}\)/);
  const snapshot = await readFile("ui/src/lib/nodeExecutionSnapshot.ts", "utf-8");
  assert.match(snapshot, /size:result\.size\?\?input\.size,\.\.\.\(realSizeOf\(result\)\)/);
  assert.match(snapshot, /positive\(result\.width\)&&positive\(result\.height\)\?\{width:result\.width,height:result\.height\}:\{\}/);
});
