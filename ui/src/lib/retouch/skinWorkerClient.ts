import type { SkinBase } from "./skinPack";
import type { SkinBaseRequest, SkinWorkerRequest, SkinWorkerResponse } from "./skinWorkerProtocol";

/** The slice of the Worker API the client uses, so tests can hand in an in-memory worker. */
export interface SkinWorkerLike {
  postMessage(message: SkinWorkerRequest): void;
  terminate(): void;
  onmessage: ((event: { data: SkinWorkerResponse }) => void) | null;
  onerror: ((event: { message?: string }) => void) | null;
  /** A response the page could not deserialize. A real Worker has this; an in-memory stand-in may leave it out. */
  onmessageerror?: ((event: unknown) => void) | null;
}

export interface SkinBaseClientOptions {
  createWorker(): SkinWorkerLike;
}

export type SkinBaseFailure = "cancelled" | "failed" | "disposed";

/** Why a build() promise did not produce a base. "cancelled" means a newer request or cancel() replaced it: not an error to show. */
export class SkinBaseError extends Error {
  readonly kind: SkinBaseFailure;

  constructor(kind: SkinBaseFailure, message: string) {
    super(message);
    this.name = "SkinBaseError";
    this.kind = kind;
  }
}

/**
 * buildSkinBase off the page thread. Only the newest request counts: build() cancels the one before it, and cancelling a
 * request that is running stops its worker, because the analysis cannot be interrupted from inside. The next request
 * starts a fresh worker (it holds no models, so starting one is cheap). The synchronous buildSkinBase stays available.
 */
export interface SkinBaseClient {
  /** Resolves with the same SkinBase buildSkinBase would return, or rejects with a SkinBaseError. */
  build(request: SkinBaseRequest): Promise<SkinBase>;
  /** Cancels the running request, if any; its promise rejects with kind "cancelled". */
  cancel(): void;
  /** Cancels and stops the worker. The client cannot be used afterwards. */
  dispose(): void;
}

export function createSkinBaseClient(options: SkinBaseClientOptions): SkinBaseClient {
  return new Client(options);
}

interface Running {
  id: number;
  raw: SkinBaseRequest["raw"];
  resolve(base: SkinBase): void;
  reject(error: SkinBaseError): void;
}

class Client implements SkinBaseClient {
  private worker: SkinWorkerLike | null = null;
  private running: Running | null = null;
  private nextId = 1;
  private disposed = false;

  constructor(private readonly options: SkinBaseClientOptions) {}

  build(request: SkinBaseRequest): Promise<SkinBase> {
    if (this.disposed) return Promise.reject(new SkinBaseError("disposed", "The skin worker client was disposed."));
    this.stopRunning(new SkinBaseError("cancelled", "A newer skin analysis replaced this one."));
    const id = this.nextId;
    this.nextId += 1;
    return new Promise<SkinBase>((resolve, reject) => {
      this.running = { id, raw: request.raw, resolve, reject };
      try {
        this.ensureWorker().postMessage({ type: "build", id, ...request });
      } catch (error) {
        this.fail(id, error instanceof Error ? error.message : String(error));
      }
    });
  }

  cancel(): void {
    this.stopRunning(new SkinBaseError("cancelled", "The skin analysis was cancelled."));
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopRunning(new SkinBaseError("disposed", "The skin worker client was disposed."));
    this.retireWorker();
  }

  private ensureWorker(): SkinWorkerLike {
    if (this.worker) return this.worker;
    const worker = this.options.createWorker();
    worker.onmessage = (event) => this.receive(worker, event.data);
    worker.onerror = (event) => this.fault(worker, event.message ?? "The skin worker crashed.");
    worker.onmessageerror = () => this.fault(worker, "The skin worker's answer could not be read.");
    this.worker = worker;
    return worker;
  }

  /**
   * A worker that errors is gone for good, running or not. An idle one is retired too, so the next build() starts a fresh
   * worker instead of posting to a dead one that would never answer.
   */
  private fault(worker: SkinWorkerLike, message: string): void {
    if (this.worker !== worker) return;
    if (this.running) this.fail(this.running.id, message);
    else this.retireWorker();
  }

  private receive(worker: SkinWorkerLike, response: SkinWorkerResponse): void {
    const running = this.running;
    if (this.worker !== worker || !running || running.id !== response.id) return;
    if (response.type === "error") {
      this.fail(running.id, response.message);
      return;
    }
    this.running = null;
    running.resolve({ ...response.base, raw: running.raw });
  }

  private fail(id: number, message: string): void {
    if (this.running?.id !== id) return;
    this.stopRunning(new SkinBaseError("failed", message));
  }

  private retireWorker(): void {
    const worker = this.worker;
    if (!worker) return;
    this.worker = null;
    worker.onmessage = null;
    worker.onerror = null;
    worker.onmessageerror = null;
    worker.terminate();
  }

  /** Rejects the running request and stops the worker it was on, so a stale answer can never arrive. */
  private stopRunning(error: SkinBaseError): void {
    const running = this.running;
    this.running = null;
    if (running) this.retireWorker();
    running?.reject(error);
  }
}
