import type { RuntimeContext } from "../../runtimeContext.js";
import type { CoreProviderId } from "../registry.js";
import type { validateAndNormalizeRefs } from "../../refs.js";
import type { NaiRequestOptions } from "../../naiOptions.js";
import type { ComfyQueueInfo } from "../../comfyImageAdapter.js";
import type { ResponseDiagnostics } from "../../responsesParse.js";

type CheckedRefs = Extract<
  ReturnType<typeof validateAndNormalizeRefs>, { refs: string[] }
>;
export type ExecutionReference = Pick<
  CheckedRefs["refDetails"][number], "b64" | "declaredMime" | "detectedMime"
>;
export interface ExecutionOptions {
  model: string;
  imageToolModel?: string | undefined;
  quality: string;
  size: string;
  moderation: string;
  mode: "auto" | "direct";
  reasoningEffort: string | undefined;
  webSearchEnabled: boolean;
}
interface ExecutionBase {
  /** Server-owned checkpoint only; never accepted from an HTTP request body. */
  kieRecovery?: import('../../kie/taskStore.js').KieRecovery;
  resumeKieTask?: boolean;
  /** The fal lane's per-attempt facts, set by the node runner for a fal request only. */
  fal?: import('../../fal/types.js').FalExecutionExtras;
  /** The provider confirmed the work and gave an id. The run ledger records it so a restart can look it up. */
  onAccepted?: (info: { taskId: string }) => void;
  provider: CoreProviderId; // resolved; never "auto" or an arbitrary string
  requestId: string | undefined;
  /**
   * The job's cancel signal. A classic job's is tethered (lib/detachedTransport.ts): the cancel cuts every step before the image
   * POST, and the request, once sent, is received until its own deadline (so a billed result is stored, not dropped).
   */
  signal: AbortSignal;
  prompt: string; // effective prompt, including element/background/size text
  rawPrompt: string; // validated user prompt; non-target lanes currently use it
  references: ExecutionReference[]; // validated, not raw request.references
  options: ExecutionOptions;
}
export type ImageExecutionRequest = ExecutionBase & (
  | { surface: "classic"; providerUrl: string | null;
      outputFormat?: string | undefined; outputCompression?: number | undefined;
      /** Most partial frames this request wants from a GPT render (0 = none); absent takes the `imageLane.partialImages` count. */
      partialImages?: number | undefined;
      background: { background: string; outputFormat?: string | undefined } | null;
      backgroundConstraint: string | undefined;
      nai: NaiRequestOptions;
      comfy: { seed?: number | undefined;
        params?: Record<string, number | string | boolean> | undefined } }
  | { surface: "node"; sourceImage: string | null;
      contextMode: "parent-plus-refs" | "parent-only";
      searchMode: "off" | "auto" | "on";
      partialImages: 0 | 2; nai: NaiRequestOptions }
  | { surface: "edit"; sourceImage: string; mask: string | null }
  | { surface: "multimode"; providerUrl: string | null;
      maxImages: number; nai: NaiRequestOptions }
);
export interface ExecutionImage {
  b64: string;
  revisedPrompt?: string | null | undefined;
  mime?: string | undefined;
  providerUrl?: string | undefined;
}
export interface SingleImageExecutionResult extends Omit<ExecutionImage, "providerUrl"> {
  providerUrl?: string | null | undefined;
  usage: Record<string, number> | null;
  webSearchCalls: number;
  text?: string | null | undefined;
  retryKind?: string | undefined;
  initialEventCount?: number | undefined;
  initialEventTypes?: Record<string, number> | undefined;
  hadReferences?: boolean | undefined;
  referencesDroppedOnRetry?: boolean | undefined;
  developerPromptDroppedOnRetry?: boolean | undefined;
  webSearchDroppedOnRetry?: boolean | undefined;
  promptId?: string | undefined;
  origin?: string | undefined;
  effectiveModel?: string | undefined;
  /** Facts about the result that belong in its sidecar under the lane's own name (fal: request id, sizes, billable units). */
  providerMeta?: Record<string, unknown> | undefined;
}
export interface SequenceImageExecutionResult {
  images: ExecutionImage[];
  originalIndexes?: number[] | undefined; // aligned with images; absent means dense indices
  usage: Record<string, number> | null;
  webSearchCalls: number;
  extraIgnored?: number | undefined;
  error?: unknown;
  text?: string | null | undefined;
  eventCount?: number | undefined;
  eventTypes?: Record<string, number> | undefined;
  diagnostics?: ResponseDiagnostics | undefined;
}
export interface ExecutionProgress {
  onPartialImage?: (partial: {
    b64: string | undefined; index: number | null | undefined
  }) => void;
  onFinalImage?: (image: ExecutionImage, index: number) => void | Promise<void>;
  onQueue?: (info: ComfyQueueInfo) => void;
}
export type ImageExecutionResult =
  | { kind: "single"; value: SingleImageExecutionResult }
  | { kind: "sequence"; value: SequenceImageExecutionResult };
export type ExecutionSurface = ImageExecutionRequest["surface"];
export type ExecutionResultFor<S extends ExecutionSurface> =
  S extends "multimode"
    ? Extract<ImageExecutionResult, { kind: "sequence" }>
    : Extract<ImageExecutionResult, { kind: "single" }>;
/** What one request for several images of the same prompt (`n: k`) answered with. */
export interface BatchImageExecutionResult {
  /** The images the answer carried and that could be read, in order; one image per attempt. The total usage of the request is on the first. */
  images: SingleImageExecutionResult[];
  /** The answer carried more images than could be read (an artifact download failed): what became of the unread ones is unknown. */
  unreadable?: unknown;
}
export interface PreparedImageExecution<S extends ExecutionSurface> {
  execute(): Promise<ExecutionResultFor<S>>;
  /**
   * Classic only, and only for lanes that can ask for `count` images of one prompt in a single request (Grok, GPT Direct).
   * Absent means each image is its own request. `count` is 2 to 10.
   */
  executeBatch?: (count: number) => Promise<BatchImageExecutionResult>;
}
export type PrepareImageExecution = <R extends ImageExecutionRequest>(
  ctx: RuntimeContext, request: R, progress?: ExecutionProgress
) => Promise<PreparedImageExecution<R["surface"]>>;
