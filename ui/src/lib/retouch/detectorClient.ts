import type { WorkerRequest, WorkerResponse } from "./detectProtocol";
import { freezeResult } from "./detectResult";
import {
  ALL_KINDS,
  DEFAULT_CACHE_SIZE,
  DEFAULT_DISPOSE_GRACE_MS,
  DEFAULT_MAX_EDGE,
  DEFAULT_MAX_SOURCE_BYTES,
  DetectorError,
  type DetectionResult,
  type DetectKind,
  type DetectSource,
} from "./detectTypes";

/** The slice of the Worker API the client uses, so tests can hand in an in-memory worker. */
export interface WorkerLike {
  postMessage(message: WorkerRequest): void;
  terminate(): void;
  onmessage: ((event: { data: WorkerResponse }) => void) | null;
  onerror: ((event: { message?: string }) => void) | null;
}

export interface DetectorClientOptions {
  createWorker(): WorkerLike;
  /** URL prefix (ending in "/") under which models/ and wasm/ are served. */
  assetBase?: string;
  maxEdge?: number;
  /** Largest source image, in bytes, the worker reads. */
  maxSourceBytes?: number;
  cacheSize?: number;
  /** How long dispose() waits for the worker's acknowledgement before terminating it. */
  disposeGraceMs?: number;
}

export interface DetectRequest {
  /** Cache key: the same id is detected once. Use the canvas version id (or any id that changes when the pixels change). */
  imageId: string;
  source: DetectSource;
  /** Defaults to every kind, so one detection serves the body, face and background-protection tools. */
  kinds?: DetectKind[];
}

export interface RetouchDetector {
  /** Fetches and initializes the models for these kinds (default all) without looking at an image. */
  warmUp(kinds?: DetectKind[]): Promise<void>;
  /** The returned result is shared with the cache: its structure is frozen and its mask arrays must not be modified. */
  detect(request: DetectRequest): Promise<DetectionResult>;
  /** Forgets one cached result, e.g. when the pixels behind an id changed. */
  evict(imageId: string): void;
  /** Stops the worker and frees the models. The detector cannot be used afterwards. */
  dispose(): void;
}

interface Pending {
  resolve(response: WorkerResponse): void;
  reject(error: DetectorError): void;
}

const CROP_KINDS: readonly DetectKind[] = ["face", "segmentation"];

interface CachedResult {
  result: DetectionResult;
  cropPair: boolean;
}

export function createDetectorClient(options: DetectorClientOptions): RetouchDetector {
  return new DetectorClient(options);
}

class DetectorClient implements RetouchDetector {
  private readonly assetBase: string;
  private readonly maxEdge: number;
  private readonly cacheSize: number;
  private readonly maxSourceBytes: number;
  private readonly disposeGraceMs: number;
  /** Bumped by evict(): a detection that began before the bump must not be cached when it finishes. */
  private readonly generations = new Map<string, number>();
  private readonly pending = new Map<number, Pending>();
  private readonly cache = new Map<string, CachedResult>();
  private readonly chains = new Map<string, Promise<unknown>>();
  private worker: WorkerLike | null = null;
  private ready: Promise<void> | null = null;
  private nextId = 1;
  private disposed = false;

  constructor(private readonly options: DetectorClientOptions) {
    this.assetBase = options.assetBase ?? "/retouch/";
    this.maxEdge = options.maxEdge ?? DEFAULT_MAX_EDGE;
    this.cacheSize = Math.max(1, options.cacheSize ?? DEFAULT_CACHE_SIZE);
    this.maxSourceBytes = options.maxSourceBytes ?? DEFAULT_MAX_SOURCE_BYTES;
    this.disposeGraceMs = options.disposeGraceMs ?? DEFAULT_DISPOSE_GRACE_MS;
  }

  async warmUp(kinds: DetectKind[] = [...ALL_KINDS]): Promise<void> {
    await this.call((id) => ({ type: "warmup", id, kinds }));
  }

  detect(request: DetectRequest): Promise<DetectionResult> {
    const kinds = request.kinds && request.kinds.length > 0 ? request.kinds : [...ALL_KINDS];
    // Calls for one image run one after another, so a second call sees the first one's cache entry instead of detecting twice.
    const run = (this.chains.get(request.imageId) ?? Promise.resolve()).then(() => this.detectOnce(request, kinds));
    const tail = run.catch(() => undefined);
    this.chains.set(request.imageId, tail);
    // Forget the chain once it is idle, so the map does not keep one entry per image id ever seen.
    void tail.then(() => { if (this.chains.get(request.imageId) === tail) this.chains.delete(request.imageId); });
    return run;
  }

  evict(imageId: string): void {
    this.cache.delete(imageId);
    this.generations.set(imageId, this.generationOf(imageId) + 1);
  }

  private generationOf(imageId: string): number {
    return this.generations.get(imageId) ?? 0;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.failAll(new DetectorError("disposed", "The detector was disposed."));
    const worker = this.worker;
    this.worker = null;
    this.ready = null;
    if (worker) this.shutDown(worker);
    this.cache.clear();
    this.chains.clear();
    this.generations.clear();
  }

  /** Asks the worker to free its models, then terminates it once it answers (or after the grace period, if it is stuck). */
  private shutDown(worker: WorkerLike): void {
    const id = this.nextId++;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      clearTimeout(timer);
      worker.onmessage = null;
      worker.onerror = null;
      worker.terminate();
    };
    worker.onmessage = (event) => { if (event.data.id === id) finish(); };
    worker.onerror = finish;
    timer = setTimeout(finish, this.disposeGraceMs);
    try {
      worker.postMessage({ type: "dispose", id });
    } catch {
      finish();
    }
  }

  private async detectOnce(request: DetectRequest, kinds: DetectKind[]): Promise<DetectionResult> {
    const generation = this.generationOf(request.imageId);
    const cached = this.touch(request.imageId);
    const missing = kinds.filter((kind) => !cached?.result.kinds.includes(kind));
    // A crop needs the face landmarks and the global map from one run; when they landed in separate runs the cached
    // result can never hold one, so both are asked for again instead of answering with a result that will not grow.
    const needsCropRun = kinds.includes("face") && kinds.includes("segmentation") && !cached?.cropPair;
    const requested = needsCropRun ? ALL_KINDS.filter((kind) => missing.includes(kind) || CROP_KINDS.includes(kind)) : missing;
    if (cached && requested.length === 0) return cached.result;
    const response = await this.call((id) => ({ type: "detect", id, imageId: request.imageId, source: request.source, kinds: requested }));
    if (response.type !== "result") throw new DetectorError("detect", "Unexpected worker answer.");
    const merged = freezeResult(cached ? mergeResults(cached.result, response.result) : response.result);
    // evict() ran while this detection was in flight: its pixels are outdated, so the caller gets the answer it asked for but the cache does not.
    if (generation === this.generationOf(request.imageId)) this.remember(merged, (cached?.cropPair ?? false) || (requested.includes("face") && requested.includes("segmentation")));
    return merged;
  }

  private touch(imageId: string): CachedResult | undefined {
    const hit = this.cache.get(imageId);
    if (hit) {
      this.cache.delete(imageId);
      this.cache.set(imageId, hit);
    }
    return hit;
  }

  private remember(result: DetectionResult, cropPair: boolean): void {
    this.cache.delete(result.imageId);
    this.cache.set(result.imageId, { result, cropPair });
    while (this.cache.size > this.cacheSize) this.cache.delete(this.cache.keys().next().value as string);
  }

  private async call(build: (id: number) => WorkerRequest): Promise<WorkerResponse> {
    if (this.disposed) throw new DetectorError("disposed", "The detector was disposed.");
    const worker = this.ensureWorker();
    this.ready ??= this.send(worker, (id) => ({ type: "init", id, assetBase: this.assetBase, maxEdge: this.maxEdge, maxSourceBytes: this.maxSourceBytes })).then(() => undefined);
    try {
      await this.ready;
    } catch (error) {
      this.retire(worker);
      throw error;
    }
    return this.send(worker, build);
  }

  /** Sends to this exact worker. If it has been retired meanwhile the call fails, it never lands on an uninitialized replacement. */
  private send(worker: WorkerLike, build: (id: number) => WorkerRequest): Promise<WorkerResponse> {
    if (this.worker !== worker) {
      const kind = this.disposed ? "disposed" : "worker";
      return Promise.reject(new DetectorError(kind, "The detection worker is no longer available."));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      worker.postMessage(build(id));
    });
  }

  private ensureWorker(): WorkerLike {
    if (this.worker) return this.worker;
    const created = this.createWorker();
    created.onmessage = (event) => this.settle(event.data);
    created.onerror = (event) => this.crashed(created, new DetectorError("worker", event.message ?? "The detection worker crashed."));
    this.worker = created;
    return created;
  }

  private createWorker(): WorkerLike {
    try {
      return this.options.createWorker();
    } catch (error) {
      if (error instanceof DetectorError) throw error;
      throw new DetectorError("worker", `Could not start the detection worker: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private crashed(worker: WorkerLike, error: DetectorError): void {
    if (this.worker !== worker) return;
    this.failAll(error);
    this.retire(worker);
  }

  /** Drops a broken worker: stops it, forgets its init, so the next call builds a fresh one. */
  private retire(worker: WorkerLike): void {
    if (this.worker !== worker) return;
    worker.onmessage = null;
    worker.onerror = null;
    worker.terminate();
    this.worker = null;
    this.ready = null;
  }

  private settle(response: WorkerResponse): void {
    const entry = this.pending.get(response.id);
    if (!entry) return;
    this.pending.delete(response.id);
    if (response.type === "error") entry.reject(new DetectorError(response.error.kind, response.error.message));
    else entry.resolve(response);
  }

  private failAll(error: DetectorError): void {
    for (const entry of this.pending.values()) entry.reject(error);
    this.pending.clear();
  }
}

/** The crop list indexes into `faces`, so it follows whichever face list survives the merge. */
export function mergeResults(base: DetectionResult, extra: DetectionResult): DetectionResult {
  const merged: DetectionResult = {
    ...base,
    kinds: [...new Set([...base.kinds, ...extra.kinds])],
    faces: extra.faces ?? base.faces,
    poses: extra.poses ?? base.poses,
    segmentation: extra.segmentation ?? base.segmentation,
  };
  const crops = extra.faces ? extra.faceSegmentations : base.faceSegmentations;
  if (crops) merged.faceSegmentations = crops;
  else delete merged.faceSegmentations;
  return merged;
}
