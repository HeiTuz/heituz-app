import assert from "node:assert/strict";
import { test } from "node:test";
import { detectSupportEnv, probeSupport } from "../ui/src/lib/retouch/detectSupport.ts";
import { createDetectWorkerHandler, type DecodedImage, type DetectorBackend } from "../ui/src/lib/retouch/detectWorkerHandler.ts";
import type { DetectKind, DetectionResult, RawDetection } from "../ui/src/lib/retouch/detectTypes.ts";
import type { WorkerRequest, WorkerResponse } from "../ui/src/lib/retouch/detectProtocol.ts";

/**
 * Chromium keeps a limited number of WebGL contexts alive and loses the oldest one when another is opened. A MediaPipe task
 * whose context is lost keeps answering, but from the last image it uploaded. This models that budget so the worker can be
 * checked for leaking contexts without a browser.
 */
class FakeGpu {
  private readonly live: { lost: boolean }[] = [];
  constructor(private readonly limit: number) {}

  open(): { lost: boolean } {
    const context = { lost: false };
    this.live.push(context);
    if (this.live.length > this.limit) this.live.shift()!.lost = true;
    return context;
  }

  release(context: { lost: boolean }): void {
    const index = this.live.indexOf(context);
    if (index >= 0) this.live.splice(index, 1);
    context.lost = true;
  }
}

function scopeOn(gpu: FakeGpu): typeof globalThis {
  class OffscreenCanvas {
    getContext(type: string) {
      if (type !== "webgl2") return null;
      const context = gpu.open();
      return { getExtension: (name: string) => (name === "WEBGL_lose_context" ? { loseContext: () => gpu.release(context) } : null) };
    }
  }
  return { WebAssembly, OffscreenCanvas, importScripts: () => undefined, createImageBitmap: () => undefined } as unknown as typeof globalThis;
}

/** Each image yields its own pose. With a lost context the backend answers from the last image it saw, as MediaPipe does. */
class GpuBackend implements DetectorBackend {
  private context: { lost: boolean } | null = null;
  private lastSeen = "";
  constructor(private readonly gpu: FakeGpu) {}

  async warmUp(): Promise<void> {
    this.context ??= this.gpu.open();
  }

  async run(image: DecodedImage, kinds: DetectKind[]): Promise<RawDetection> {
    if (!this.context?.lost) this.lastSeen = image.pixels as string;
    const x = this.lastSeen === "a" ? 0.25 : 0.75;
    return { faces: [], poses: kinds.includes("pose") ? [[{ x, y: 0.5, z: 0, visibility: 1 }]] : [], segmentation: null };
  }

  dispose(): void {}
}

async function detectInTurn(sequence: { image: string; kinds: DetectKind[] }[]): Promise<number[]> {
  const gpu = new FakeGpu(4);
  const scope = scopeOn(gpu);
  const answers = new Map<number, WorkerResponse>();
  const handle = createDetectWorkerHandler({
    backend: new GpuBackend(gpu),
    probeSupport: () => probeSupport(detectSupportEnv(scope)),
    decode: async (source) => ({ original: { width: 10, height: 10 }, input: { width: 10, height: 10 }, pixels: source, close: () => undefined }),
    post: (response) => { answers.set(response.id, response); },
  });
  const xs: number[] = [];
  let id = 0;
  for (const { image, kinds } of sequence) {
    const request: WorkerRequest = { type: "detect", id: ++id, imageId: `${image}-${id}`, source: image, kinds };
    await handle(request);
    const response = answers.get(id);
    assert.equal(response?.type, "result", JSON.stringify(response));
    xs.push((response as { result: DetectionResult }).result.poses![0][0].x);
  }
  return xs;
}

test("two different images detected in turn with partial kinds keep giving their own landmarks", async () => {
  for (const kinds of [["pose"], ["face", "pose"]] as DetectKind[][]) {
    const sequence = Array.from({ length: 10 }, (_, i) => ({ image: i % 2 === 0 ? "a" : "b", kinds }));
    assert.deepEqual(await detectInTurn(sequence), sequence.map(({ image }) => (image === "a" ? 0.25 : 0.75)), kinds.join(","));
  }
});

test("the WebGL2 support probe gives back the context it opened", () => {
  const gpu = new FakeGpu(2);
  const held = gpu.open();
  for (let i = 0; i < 3; i += 1) assert.equal(detectSupportEnv(scopeOn(gpu)).webgl2, true);
  assert.equal(held.lost, false);
});
