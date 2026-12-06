import type { WorkerRequest, WorkerResponse } from "./detectProtocol";
import { buildDetectionResult, resultTransferList } from "./detectResult";
import {
  DEFAULT_MAX_EDGE,
  DEFAULT_MAX_SOURCE_BYTES,
  DetectorError,
  type DetectKind,
  type DetectSource,
  type RawDetection,
  type Size,
  type SupportProbe,
} from "./detectTypes";

/** An image already decoded (and shrunk) inside the worker. `pixels` is opaque here: an ImageBitmap in the browser. */
export interface DecodedImage {
  original: Size;
  input: Size;
  pixels: unknown;
  close(): void;
}

export interface DetectorBackend {
  /** Loads the models for these kinds. Idempotent: models already loaded stay loaded. */
  warmUp(kinds: DetectKind[], assetBase: string): Promise<void>;
  run(image: DecodedImage, kinds: DetectKind[], assetBase: string): Promise<RawDetection>;
  dispose(): void;
}

export interface HandlerDeps {
  backend: DetectorBackend;
  probeSupport(): SupportProbe;
  decode(source: DetectSource, maxEdge: number, maxSourceBytes: number): Promise<DecodedImage>;
  post(response: WorkerResponse, transfer: ArrayBuffer[]): void;
}

/** The worker side of the message contract. Kept free of browser globals so a fake backend and decoder can drive it in tests. */
export function createDetectWorkerHandler(deps: HandlerDeps): (request: WorkerRequest) => Promise<void> {
  const worker = new DetectWorker(deps);
  return (request) => worker.handle(request);
}

class DetectWorker {
  private assetBase = "/retouch/";
  private maxEdge = DEFAULT_MAX_EDGE;
  private maxSourceBytes = DEFAULT_MAX_SOURCE_BYTES;
  private support: SupportProbe | null = null;
  private readonly backend: DetectorBackend;

  constructor(private readonly deps: HandlerDeps) {
    this.backend = deps.backend;
  }

  /** Probed once per worker: the environment does not change, and the real probe opens a WebGL context each time. */
  private requireSupport(): void {
    this.support ??= this.deps.probeSupport();
    requireSupport(this.support);
  }

  async handle(request: WorkerRequest): Promise<void> {
    try {
      const response = await this.dispatch(request);
      this.deps.post(response, response.type === "result" ? resultTransferList(response.result) : []);
    } catch (error) {
      this.deps.post({ type: "error", id: request.id, error: describeError(error) }, []);
    }
  }

  private async dispatch(request: WorkerRequest): Promise<WorkerResponse> {
    switch (request.type) {
      case "init":
        this.assetBase = request.assetBase;
        this.maxEdge = request.maxEdge;
        this.maxSourceBytes = request.maxSourceBytes;
        return { type: "ok", id: request.id };
      case "warmup":
        this.requireSupport();
        await this.backend.warmUp(request.kinds, this.assetBase);
        return { type: "ok", id: request.id };
      case "detect":
        return this.detect(request);
      case "dispose":
        this.backend.dispose();
        return { type: "ok", id: request.id };
    }
  }

  private async detect(request: Extract<WorkerRequest, { type: "detect" }>): Promise<WorkerResponse> {
    this.requireSupport();
    const image = await this.decode(request.source);
    try {
      await this.backend.warmUp(request.kinds, this.assetBase);
      const raw = await this.backend.run(image, request.kinds, this.assetBase);
      const result = buildDetectionResult({ imageId: request.imageId, original: image.original, input: image.input, kinds: request.kinds, raw });
      return { type: "result", id: request.id, result };
    } finally {
      image.close();
    }
  }

  private async decode(source: DetectSource): Promise<DecodedImage> {
    try {
      return await this.deps.decode(source, this.maxEdge, this.maxSourceBytes);
    } catch (error) {
      throw error instanceof DetectorError ? error : new DetectorError("decode", messageOf(error));
    }
  }
}

function requireSupport(probe: SupportProbe): void {
  if ("reason" in probe) throw new DetectorError("unsupported", `This browser cannot run on-device detection (missing ${probe.reason}).`);
}

function describeError(error: unknown): { kind: DetectorError["kind"]; message: string } {
  if (error instanceof DetectorError) return { kind: error.kind, message: error.message };
  return { kind: "detect", message: messageOf(error) };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
