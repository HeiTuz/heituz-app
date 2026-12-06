/**
 * The fal queue lane's vocabulary: what a port sends and gets back, and the errors it raises.
 *
 * The port is the cloud boundary. During development the app calls fal
 * itself (directPort.ts); in P6 the same interface is implemented over the app's own job API, and nothing above it
 * changes. A lookup (status, result, download) is a different, smaller interface than a submission: the type of
 * `FalLookupPort` has no `submit`, so code that only looks a request up cannot send a new one.
 */

/** Where a queued request lives. Every URL has passed the host policy of the port that made it. */
export interface FalRef {
  readonly endpointId: string;
  readonly requestId: string;
  readonly statusUrl: string;
  readonly responseUrl: string;
  readonly cancelUrl: string;
}

export interface FalAck extends FalRef {
  /** The URLs were derived from the endpoint id because the ones fal answered with were not trusted. */
  readonly urlsDerived: boolean;
}

export interface FalSubmitOptions {
  readonly startTimeoutSeconds: number;
  readonly lifecycleSeconds: number;
}

export type FalQueueState = "IN_QUEUE" | "IN_PROGRESS" | "COMPLETED";

export interface FalStatus {
  readonly state: FalQueueState;
  readonly queuePosition?: number | undefined;
  /** Only on a request that ended with an error; fal reports a failure as COMPLETED too. */
  readonly error?: string | undefined;
  readonly errorType?: string | undefined;
}

export interface FalImageOut {
  readonly readCompleted?: (signal: AbortSignal) => Promise<FalDownload>;
  readonly url: string;
  readonly width?: number | undefined;
  readonly height?: number | undefined;
  readonly contentType?: string | undefined;
}

export interface FalResult {
  readonly images: readonly FalImageOut[];
  /** `X-Fal-Billable-Units` of the answer, when fal sent it. */
  readonly billableUnits: string | null;
}

export interface FalCancelAck {
  readonly code: "CANCELLATION_REQUESTED" | "ALREADY_COMPLETED" | "NOT_FOUND" | "REJECTED";
  readonly httpStatus: number;
}

export interface FalDownload {
  readonly bytes: Uint8Array;
  readonly contentType?: string | undefined;
}

export interface FalQueuePort {
  /** `attemptId` is the engine's id of this attempt (a new attempt has a new one); a port that needs a stable key for it, the cloud's, reads it. */
  submit(input: { endpointId: string; payload: unknown; options: FalSubmitOptions; signal: AbortSignal; attemptId?: string | undefined }): Promise<FalAck>;
  status(ref: FalRef, signal: AbortSignal): Promise<FalStatus>;
  result(ref: FalRef, signal: AbortSignal): Promise<FalResult>;
  /** Best effort: a queued request is removed, one that is running may still finish. */
  cancel(ref: FalRef, signal: AbortSignal): Promise<FalCancelAck>;
  /** The result file. Never carries the account's key. */
  download(url: string, signal: AbortSignal): Promise<FalDownload>;
}

/** What a lookup is given. It cannot submit. */
export type FalLookupPort = Pick<FalQueuePort, "status" | "result" | "download">;

/** A non-2xx answer of fal (or of the port standing in for it). */
export class FalHttpError extends Error {
  readonly code = "FAL_HTTP_ERROR";
  /**
   * `errorTypes` are the machine-readable error types fal named in the answer (`detail[].type` of a model-level error, `error_type`
   * of a request-level one, the `X-Fal-Error-Type` header), read by the port that got the answer; never free text.
   */
  constructor(readonly httpStatus: number, readonly operation: "submit" | "status" | "result" | "cancel" | "download", readonly detail = "",
    readonly errorTypes: readonly string[] = []) {
    super(`fal ${operation} answered HTTP ${httpStatus}`);
  }
}

/**
 * An error that already says what it means for the ledger. `outcome` is what the engine's classifier believes first;
 * `lookup: false` marks an unknown that no lookup can resolve any more (the result expired), so it is not parked.
 * An error decided by the job (not by an HTTP answer) carries no `status`, so the classifier's 5xx rule cannot see it.
 */
export class FalError extends Error {
  outcome?: "failed" | "unknown";
  lookup?: false;
  constructor(readonly code: string, message: string, options: { outcome?: "failed" | "unknown"; lookup?: false; cause?: unknown } = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "FalError";
    if (options.outcome) this.outcome = options.outcome;
    if (options.lookup === false) this.lookup = false;
  }
}

/** Test seam, awaited at each named point of a run (a test kills the process or throws there). Never set in a product build. */
export type FalCheckpointName = "receipt-reserved" | "post-answered" | "receipt-accepted" | "file-downloaded" | "file-kept";
export type FalCheckpoint = (name: FalCheckpointName) => void | Promise<void>;

/** Whether the account may have been charged for a request that did not give a result. */
export type FalCharge = "none" | "possible" | "unknown";

/** Facts about a result that go into the sidecar and the receipt. */
export interface FalResultFacts {
  readonly requestId: string;
  readonly endpointId: string;
  readonly billableUnits: string | null;
  readonly falWidth: number | null;
  readonly falHeight: number | null;
  readonly width: number | null;
  readonly height: number | null;
  readonly contentType: string | null;
}

/** The ids a sidecar needs that the plan's parameters do not carry; stored with the receipt (no prompt, no image). */
export interface FalSidecarContext {
  readonly sessionId: string | null;
  readonly clientNodeId: string | null;
  readonly parentNodeId: string | null;
  readonly refsCount: number;
  readonly elementRevisions: unknown;
}

/** What the node runner hands the execution besides the generic request (see ExecutionBase.fal). */
export interface FalExecutionExtras {
  readonly attemptId: string;
  readonly jobRequestId: string;
  readonly format: string;
  readonly context: FalSidecarContext;
  /** Keeps the returned bytes in the recovery folder before anything else is done with them. */
  readonly keep: (b64: string, ext: string) => Promise<void>;
  readonly onQueue?: ((info: { position: number | null }) => void) | undefined;
}
