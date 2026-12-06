import { createDetectWorkerHandler, type DecodedImage, type DetectorBackend } from "../ui/src/lib/retouch/detectWorkerHandler.ts";
import { createDetectorClient, type WorkerLike } from "../ui/src/lib/retouch/detectorClient.ts";
import { SEGMENT_CLASSES, type DetectKind, type RawDetection, type SupportProbe } from "../ui/src/lib/retouch/detectTypes.ts";
import type { WorkerRequest, WorkerResponse } from "../ui/src/lib/retouch/detectProtocol.ts";

/** A detector that returns the same fixed landmarks for every image and records what it was asked. */
export class FakeBackend implements DetectorBackend {
  warmUps: DetectKind[][] = [];
  runs: { kinds: DetectKind[]; input: { width: number; height: number } }[] = [];
  disposed = false;
  failWith: Error | null = null;
  private gate: Promise<void> | null = null;
  private markStarted: () => void = () => {};

  /** Makes the next run wait until release() is called. `started` settles once a run is actually waiting. */
  armGate(): { started: Promise<void>; release: () => void } {
    let release: () => void = () => {};
    this.gate = new Promise<void>((resolve) => { release = resolve; });
    const started = new Promise<void>((resolve) => { this.markStarted = resolve; });
    return { started, release };
  }

  async warmUp(kinds: DetectKind[]): Promise<void> {
    this.warmUps.push([...kinds]);
    if (this.failWith) throw this.failWith;
  }

  async run(image: DecodedImage, kinds: DetectKind[]): Promise<RawDetection> {
    this.runs.push({ kinds: [...kinds], input: { ...image.input } });
    this.markStarted();
    if (this.gate) await this.gate;
    if (this.failWith) throw this.failWith;
    const mask = new Float32Array(256 * 256).fill(0.5);
    return {
      faces: kinds.includes("face") ? [Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5, z: 0 }))] : [],
      poses: kinds.includes("pose") ? [Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, z: 0, visibility: 1 }))] : [],
      segmentation: kinds.includes("segmentation") ? { width: 256, height: 256, classes: SEGMENT_CLASSES.map(() => mask.slice()) } : null,
    };
  }

  dispose(): void {
    this.disposed = true;
  }
}

/** An in-memory Worker. After crash() it is dead: it ignores everything sent to it and never answers, like a real crashed worker. */
export class FakeWorker implements WorkerLike {
  sent: WorkerRequest[] = [];
  terminated = false;
  dead = false;
  onmessage: WorkerLike["onmessage"] = null;
  onerror: WorkerLike["onerror"] = null;
  private held: WorkerRequest[] | null = null;

  constructor(private readonly handle: (request: WorkerRequest) => Promise<void>) {}

  postMessage(message: WorkerRequest): void {
    this.sent.push(message);
    if (this.dead || this.terminated) return;
    if (this.held) this.held.push(message);
    else void this.handle(message);
  }

  terminate(): void {
    this.terminated = true;
  }

  /** Answers nothing until release(), so a test can crash the worker while its request is still in flight. */
  holdRequests(): void {
    this.held = [];
  }

  release(): void {
    const queued = this.held ?? [];
    this.held = null;
    for (const message of queued) void this.handle(message);
  }

  crash(message: string): void {
    this.dead = true;
    this.onerror?.({ message });
  }

  deliver(response: WorkerResponse): void {
    if (!this.dead) this.onmessage?.({ data: response });
  }
}

export interface Harness {
  backend: FakeBackend;
  /** Every worker the client has created, oldest first. */
  workers: FakeWorker[];
  decoded: { maxEdge: number; closed: boolean }[];
  transfers: ArrayBuffer[][];
  decodeError: { value: Error | null };
  support: { value: SupportProbe };
  /** The next createWorker() call throws this instead of returning a worker. */
  createError: { value: Error | null };
  /** The next created worker holds its requests until release(). */
  holdNextWorker: { value: boolean };
}

/** Wires a client straight to real worker handlers through in-memory "workers" so the whole message contract runs. */
export function createHarness(options: { cacheSize?: number; disposeGraceMs?: number; original?: { width: number; height: number } } = {}) {
  const backend = new FakeBackend();
  const workers: FakeWorker[] = [];
  const decoded: Harness["decoded"] = [];
  const transfers: ArrayBuffer[][] = [];
  const decodeError: Harness["decodeError"] = { value: null };
  const support: Harness["support"] = { value: { supported: true } };
  const createError: Harness["createError"] = { value: null };
  const holdNextWorker: Harness["holdNextWorker"] = { value: false };
  const waiters: ((worker: FakeWorker) => void)[] = [];
  const original = options.original ?? { width: 4096, height: 3072 };

  function createWorker(): FakeWorker {
    if (createError.value) {
      const error = createError.value;
      createError.value = null;
      throw error;
    }
    const handle = createDetectWorkerHandler({
      backend,
      probeSupport: () => support.value,
      decode: async (_source, maxEdge) => {
        if (decodeError.value) throw decodeError.value;
        const entry = { maxEdge, closed: false };
        decoded.push(entry);
        const scale = Math.min(1, maxEdge / Math.max(original.width, original.height));
        return {
          original,
          input: { width: Math.round(original.width * scale), height: Math.round(original.height * scale) },
          pixels: null,
          close: () => { entry.closed = true; },
        };
      },
      post: (response, transfer) => {
        transfers.push(transfer);
        worker.deliver(response);
      },
    });
    const worker = new FakeWorker(handle);
    if (holdNextWorker.value) {
      holdNextWorker.value = false;
      worker.holdRequests();
    }
    workers.push(worker);
    for (const resolve of waiters.splice(0)) resolve(worker);
    return worker;
  }

  const client = createDetectorClient({ createWorker, cacheSize: options.cacheSize, disposeGraceMs: options.disposeGraceMs, assetBase: "/retouch/" });
  const harness: Harness = { backend, workers, decoded, transfers, decodeError, support, createError, holdNextWorker };
  return {
    client,
    ...harness,
    /** Settles with the next worker the client creates, so a test can act on it exactly when it exists. */
    nextWorker(): Promise<FakeWorker> {
      return new Promise((resolve) => { waiters.push(resolve); });
    },
    /** The most recently created worker. */
    get worker(): FakeWorker {
      return workers[workers.length - 1];
    },
  };
}

export const blobSource = (name: string) => `blob:test/${name}`;
