import { randomUUID } from "node:crypto";
import { derivedQueueUrls } from "../lib/fal/models.ts";
import { FalError, FalHttpError, type FalAck, type FalCancelAck, type FalDownload, type FalQueuePort, type FalRef, type FalResult, type FalStatus } from "../lib/fal/types.ts";

/**
 * A fal queue that lives in memory: the `FalQueuePort` the lane runs against, with the submit / status / result / cancel / download
 * of a request counted and told how to misbehave. No socket is opened and nothing leaves the process. The failures it raises are the
 * ones a real port raises (FalHttpError for an HTTP answer, FalError FAL_SUBMISSION_UNKNOWN for a submission whose answer was lost).
 */

export type SubmitMode =
  | { kind: "accept" }
  /** The queue answers with this HTTP status and does not accept the request. */
  | { kind: "http"; status: number; body?: string }
  /** The request is accepted and recorded, then the answer is lost. */
  | { kind: "reset-after-accept" }
  /** The answer carries no request id. */
  | { kind: "no-id" };

export interface FakeRequest {
  readonly id: string;
  readonly endpoint: string;
  readonly payload: Record<string, unknown>;
  readonly submittedAtMs: number;
  /** How many times the status of this request was asked. */
  polls: number;
  /** Status asks held open without an answer (`stallStatusFrom`); they are not counted in `polls`. */
  stalledPolls: number;
  /** `removed`: a cancel took it out of the queue; the status then reports an error. */
  removed: boolean;
  cancelCalls: number;
  resultCalls: number;
}

export interface PostRecord {
  readonly endpoint: string;
  readonly body: Record<string, unknown>;
  readonly requestId: string | null;
}

const QUEUE_BASE = "https://queue.fal.run";

export class FakeFalQueue {
  readonly requests = new Map<string, FakeRequest>();
  readonly posts: PostRecord[] = [];

  submit: SubmitMode = { kind: "accept" };
  /** Status asks that answer "not finished" before one answers COMPLETED (the first is IN_QUEUE, the rest IN_PROGRESS). */
  completeAfter = 1;
  /** Once a request has been asked this many times, its next status ask is held open until the caller's signal aborts (null: never). A test that
   *  waits for `stalledPolls` knows the client already consumed every earlier answer. */
  stallStatusFrom: number | null = null;
  /** While true no request completes. `release()` lets them. */
  hold = false;
  /** A COMPLETED request that failed. */
  failure: { errorType?: string; error: string } | null = null;
  /** The next N status asks answer this HTTP status instead. */
  statusHttp: { status: number; times: number } | null = null;
  /** The next N result asks answer this HTTP status; `body` is the error answer (default: a plain `detail`). */
  resultHttp: { status: number; times: number; body?: unknown } | null = null;
  /** A result of another shape than `{images: [...]}` is not modelled: `resultBody.images` replaces the image list (the lane must not call that "no result"). */
  resultBody: { images?: unknown[] } | null = null;
  /** The file host answers this status for a result file (null: the image). */
  fileStatus: number | null = null;
  emptyImages = false;
  billableUnits: string | null = "1";
  imageSize = { width: 1024, height: 1024 };
  /** A cancel of a request that is already running does not stop it (fal: "may complete"). */
  cancelStopsRunning = false;
  /** While set, a submission is recorded and then waits for it (or for the caller's signal): the test opens it. */
  submitGate: Promise<void> | null = null;

  private constructor(private readonly png: Buffer) {}

  static async start(png: Buffer): Promise<FakeFalQueue> {
    return new FakeFalQueue(png);
  }

  /** Nothing is open; kept so a test's teardown reads the same as before. */
  async close(): Promise<void> {}

  release(): void { this.hold = false; }

  /** Submissions that reached the queue (a lost answer still counts: the work exists). */
  get accepted(): number { return this.requests.size; }

  postsOf(fingerprintPart: string): PostRecord[] {
    return this.posts.filter((post) => JSON.stringify(post.body).includes(fingerprintPart));
  }

  port(): FalQueuePort {
    return {
      submit: (input) => this.doSubmit(input.endpointId, input.payload as Record<string, unknown>, input.signal),
      status: (ref, signal) => this.doStatus(ref, signal),
      result: async (ref) => this.doResult(ref),
      cancel: async (ref) => this.doCancel(ref),
      download: async () => this.doDownload(),
    };
  }

  private async doSubmit(endpoint: string, body: Record<string, unknown>, signal: AbortSignal): Promise<FalAck> {
    const mode = this.submit;
    if (mode.kind === "http") {
      this.posts.push({ endpoint, body, requestId: null });
      throw new FalHttpError(mode.status, "submit", (mode.body ?? JSON.stringify({ detail: "refused" })).slice(0, 300));
    }
    const id = randomUUID();
    if (mode.kind !== "no-id") this.requests.set(id, { id, endpoint, payload: body, submittedAtMs: Date.now(), polls: 0, stalledPolls: 0, removed: false, cancelCalls: 0, resultCalls: 0 });
    this.posts.push({ endpoint, body, requestId: mode.kind === "no-id" ? null : id });
    if (this.submitGate) await this.until(this.submitGate, signal);
    if (mode.kind === "reset-after-accept") throw new FalError("FAL_SUBMISSION_UNKNOWN", "The answer to the submission was lost", { outcome: "unknown" });
    if (mode.kind === "no-id") throw new FalError("FAL_SUBMISSION_UNKNOWN", "fal answered without a usable request id", { outcome: "unknown" });
    return { endpointId: endpoint, requestId: id, ...derivedQueueUrls(QUEUE_BASE, endpoint, id), urlsDerived: false };
  }

  /** Waits for a promise, or throws the signal's reason when the caller gives up first (a fetch that is aborted). */
  private until(promise: Promise<unknown>, signal: AbortSignal): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (signal.aborted) return reject(signal.reason);
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      promise.then(resolve, reject);
    });
  }

  private known(ref: FalRef, operation: "status" | "result"): FakeRequest {
    const request = this.requests.get(ref.requestId);
    if (!request) throw new FalHttpError(404, operation, JSON.stringify({ detail: "Request not found" }));
    return request;
  }

  private async doStatus(ref: FalRef, signal: AbortSignal): Promise<FalStatus> {
    const request = this.known(ref, "status");
    if (this.statusHttp && this.statusHttp.times > 0) {
      this.statusHttp.times--;
      throw new FalHttpError(this.statusHttp.status, "status", JSON.stringify({ detail: "status unavailable" }));
    }
    if (this.stallStatusFrom !== null && request.polls >= this.stallStatusFrom) {
      request.stalledPolls++;
      return await this.until(new Promise<never>(() => {}), signal) as never;
    }
    request.polls++;
    if (request.removed) return { state: "COMPLETED", error: "Request was cancelled", errorType: "client_cancelled" };
    if (this.hold || request.polls <= this.completeAfter) {
      return { state: request.polls === 1 ? "IN_QUEUE" : "IN_PROGRESS", ...(request.polls === 1 ? { queuePosition: 1 } : {}) };
    }
    if (this.failure) return { state: "COMPLETED", error: this.failure.error, ...(this.failure.errorType === undefined ? {} : { errorType: this.failure.errorType }) };
    return { state: "COMPLETED" };
  }

  private doResult(ref: FalRef): FalResult {
    const request = this.known(ref, "result");
    request.resultCalls++;
    if (this.resultHttp && this.resultHttp.times > 0) {
      this.resultHttp.times--;
      throw new FalHttpError(this.resultHttp.status, "result", JSON.stringify(this.resultHttp.body ?? { detail: "result unavailable" }).slice(0, 300));
    }
    const listed = this.resultBody?.images ?? (this.emptyImages ? [] : [{ url: `https://v3.fal.media/files/${request.id}.png`, ...this.imageSize, content_type: "image/png" }]);
    const images = (listed as { url: string; width?: number; height?: number; content_type?: string }[]).map((image) => ({
      url: image.url, ...(image.width === undefined ? {} : { width: image.width }), ...(image.height === undefined ? {} : { height: image.height }),
      ...(image.content_type === undefined ? {} : { contentType: image.content_type }) }));
    return { images, billableUnits: this.billableUnits };
  }

  private doCancel(ref: FalRef): FalCancelAck {
    const request = this.requests.get(ref.requestId);
    if (!request) return { code: "NOT_FOUND", httpStatus: 404 };
    request.cancelCalls++;
    const completed = !this.hold && request.polls > this.completeAfter;
    if (completed) return { code: "ALREADY_COMPLETED", httpStatus: 400 };
    const running = request.polls > 1;
    if (!running || this.cancelStopsRunning) request.removed = true;
    return { code: "CANCELLATION_REQUESTED", httpStatus: 202 };
  }

  private doDownload(): FalDownload {
    if (this.fileStatus !== null) throw new FalHttpError(this.fileStatus, "download", `file host answered ${this.fileStatus}`);
    return { bytes: new Uint8Array(this.png), contentType: "image/png" };
  }
}
