import type { Node as FlowNode, Edge as FlowEdge } from "@xyflow/react";
import type { ImageToolModel, Count, Format, GenerateItem, EmbeddedGenerationMetadata, Moderation, MultimodeSequenceStatus, Provider, Quality, SizePreset, VideoContinuityLineage } from "../types";
import type { ClientNodeId } from "../lib/graph";
import type { ImaErrorCode } from "../lib/errorCodes";
import type { CustomSizeAdjustmentReason } from "../lib/size";
import type { MpwSpread } from "../../../lib/mpw/target";

export type GalleryScope = "current-session" | "all";

/** The two side panels of the library screen; neither is remembered across launches. */
export type LibraryPanels = { nav: boolean; info: boolean };

export type AssetItem = {
  id: string;
  kind: "image" | "video" | "element" | "preset" | "template";
  name: string;
  filePath: string | null;
  folderId: string | null;
  notes: string | null;
  metadata: Record<string, unknown> | null;
  tags: string[];
  createdAt: number;
  updatedAt: number;
};

export type AssetFolder = { id: string; name: string; parentId: string | null; createdAt: number; updatedAt: number };
export type AssetsFilters = { kind: string | null; folderId: string | null; tag: string | null; q: string };

export type VideoDefaults = {
  model: string | false;
  duration: number;
  resolution: string;
  aspectRatio: string;
  /**
   * What a lone tray reference means. One image is ambiguous — as a first frame it
   * gets animated, as a reference it guides a new scene — and only the user knows
   * which they meant.
   */
  singleRefMode: "image-to-video" | "reference-to-video";
};

export type PersistedInFlight = {
  kieTaskId?: string | null;
  kieTaskState?: string;
  id: string;
  prompt: string;
  startedAt: number;
  composerPrompt?: string;
  composerInsertedPrompts?: InsertedPrompt[];
  phase?: string;
  sessionId?: string | null;
  parentNodeId?: string | null;
  clientNodeId?: string | null;
  kind?: "classic" | "node" | "multimode" | "video";
};

export type ServerInFlightJob = {
  requestId: string;
  kind?: string;
  prompt?: string;
  startedAt: number;
  phase?: string;
  meta?: Record<string, unknown>;
};

export type ServerTerminalJob = ServerInFlightJob & {
  status?: "completed" | "error" | "canceled";
  finishedAt?: number;
  durationMs?: number;
  httpStatus?: number;
  errorCode?: string;
};

export type InflightQueryScope = {
  kind: NonNullable<PersistedInFlight["kind"]>;
  sessionId?: string;
};

export type InsertedPrompt = {
  id: string;
  name: string;
  text: string;
  placement?: "before" | "after";
};

export type GraphSaveReason =
  | "debounced"
  | "manual"
  | "switch-session"
  | "recovery"
  | "beforeunload"
  | "queued"
  | "edge-disconnect"
  | "node-complete"
  | "video-node-complete";
export type GraphSaveResult = "saved" | "skipped" | "conflict" | "failed";

export type ImageNodeStatus =
  | "empty"
  | "pending"
  | "reconciling"
  | "ready"
  | "stale"
  | "asset-missing"
  | "error";

/** One cell of a node's image batch. Slot numbers never change; array index = slot. */
export type BatchCell = {
  slot: number;
  state: "done" | "working" | "failed" | "skipped" | "canceled" | "doubt";
  url?: string;
  nodeId?: string;
  reasonCode?: string | null;
  reason?: string | null;
  /** The prompt this image was sent with (a varying writer gives every image its own, U3c). */
  prompt?: string;
};

/**
 * The generation options a workflow node carries. A node made from the `basic-image` template holds only the options the form
 * bound (`requestOptions`, `promptMode`); presets and inserted prompts belong to older drafts and are absent there, and a lane that
 * binds no image option (Gemini API) has no `requestOptions` either. `presetIds` stays as a field older drafts and saved files
 * carry: the built-in styles it named are gone, so it is kept as stored and adds nothing to a prompt. One reader is left,
 * `basicImageCanvas`, which will not open a canvas as the create form while the list is not empty.
 */
export type WorkflowDraft = {
  version?: 1;
  presetIds?: string[];
  insertedPrompts?: InsertedPrompt[];
  requestOptions?: import('../lib/imageOptionSupport').ImageOptionValues;
  promptMode: "auto" | "direct";
};

export type ImageNodeData = {
  characterSheet?: import("../../../shared/workflow/characterSheet").CharacterSheet;
  characterSheetReference?: "face" | "outfit";
  /** A styling (worn-look) text node: its options and its photos by slot. `prompt` is derived from both (composeStylingPrompt) and never edited by hand. */
  styling?: import("../../../shared/workflow/styling").Styling;
  slots?: import("../../../shared/workflow/styling").StylingSlotsData;
  n?: number;
  batchImages?: { nodeId: string; url: string; prompt?: string }[];
  batchTotal?: number;
  /** Per-cell batch state; array index = slot. Cell slots never change. */
  batchCells?: BatchCell[];
  /** The in-progress "retry failed cells only" run: its image steps (ordinal order) map onto `slots` in order. */
  batchRetry?: { requestId: string; slots: number[] } | null;
  /**
   * A run was submitted for this node and the answer never came back: the server may have taken it. While this is set nothing is
   * submitted for the node again; the ledger is asked for `requestId` first. Memory only: never saved with the graph.
   */
  runSubmission?: { requestId: string; at: number } | null;
  creditFixture?:import('../lib/nodeCreditFixture').NodeCreditFixtureConfig;
  pendingExecution?: import('../lib/nodeExecutionSnapshot').NodeRunSnapshot;
  resultExecution?: import('../lib/nodeExecutionSnapshot').NodeResultSnapshot;
  /** The real pixels of the shown file for a node restored without a result snapshot; counts only while `url` is the shown image. */
  imagePixels?: { url: string; width: number; height: number };
  workflowDraft?: WorkflowDraft;
  kieTaskId?: string | null;
  kieTaskState?: string;
  nodeType?: "text-input" | "mpw" | "element-reference" | "video-generate" | "fal-video" | "image-save" | "text-save" | "image-layers" | "image-segment" | "image-pick";
  /** The settings of a layers node (the task's own names: shared/workflow/splitNodes.ts holds the limits). An absent value is the default. */
  layersPrompt?: string;
  layersSize?: import("../lib/layers").LayersSize;
  maxImages?: number;
  textRecognition?: boolean;
  /** Which item of its split node's result a pick node is meant to hand on: `split.items[].index`. A parameter (shared/workflow/pickNode.ts); null until one is chosen. */
  pickIndex?: number | null;
  /** The file a pick node really chose and the upstream request it was chosen under. A run fact, saved with the graph, never a parameter or part of a hash. */
  pickBinding?: { filename: string; requestId: string | null } | null;
  /** What a split node (layers, segment) last did: its request, its files and the one it hands downstream. Saved with the graph, never a parameter or part of a hash. */
  split?: import("../lib/splitNode").SplitNodeState | null;
  /** Settings of a Grok Video node (shared/workflow/videoNode.ts holds the allowed values). An absent value is the default. */
  videoResolution?: import("../../../shared/workflow/videoNode").VideoResolution;
  videoAspectRatio?: import("../../../shared/workflow/videoNode").VideoAspectRatio;
  videoDuration?: number;
  /** What a single connected image means: the first frame (`start`) or a reference. Two or more are always references. */
  videoImageRole?: import("../../../shared/workflow/videoNode").VideoImageRole;
  /** Settings of a fal video node, whose model (falModel) is fixed when the node is made (shared/workflow/falVideoNode.ts). An absent value is the model's default. */
  falModel?: import("../../../shared/video/falVideo").FalVideoModelId;
  falDuration?: number;
  falResolution?: import("../../../shared/video/falVideo").FalVideoResolution;
  falAspectRatio?: string;
  falAudio?: boolean;
  falEndFrame?: boolean;
  /** What the server last said about the request of a fal video node. A fact of this page, never saved into a template or hash. */
  falJob?: import("../lib/falVideoNodeKind").FalNodeJob | null;
  /** A save node shown at double width with larger slides. View only: saved with the graph, never part of a plan or hash. */
  wide?: boolean;
  /** How many image input slots (`img1`..`imgK`) a generate node draws. View only: saved with the graph, never part of a plan or hash. */
  inputCount?: number;
  /** An MPW node with its output preview folded (only offered while a text-save node shows the sentence). View only: saved with the graph, never part of a plan or hash. */
  outputCollapsed?: boolean;
  /** How widely an MPW node varies the staging between the image nodes it feeds (U3c). A parameter: it is part of the plan. */
  mpwVariation?: { spread: MpwSpread };
  mpwEnabled?: boolean;
  authModelNode?: boolean;
  mpwEngine?: "codex" | "claude" | "grok";
  mpwModel?: string;
  workflowPhase?: "preparing" | "ready" | "error" | "canceled";
  workflowOutput?: string;
  /** Every text the node wrote in its last run when it wrote one per image (U3c), in image order; unset when it wrote one. */
  workflowOutputs?: string[];
  /** Whether the last run called the prompt step or took an earlier result of it (the node's chip). Unset when it has not run. */
  workflowOrigin?: "run" | "reused" | undefined;
  workflowError?: string;
  clientId: ClientNodeId;
  serverNodeId: string | null;
  parentServerNodeId: string | null;
  /** Cha phu: chi lay ANH cua tung node lam tham chieu, khong phai anh goc dem di sua. */
  extraParentServerNodeIds?: string[];
  prompt: string;
  imageUrl: string | null;
  status: ImageNodeStatus;
  pendingRequestId: string | null;
  recoveryRequestId?: string | null;
  /** The ledger attempt that stops this node from being generated again (outcome unknown, or waiting to be looked up). */
  ledgerHold?: import("../lib/nodeLedgerHold").NodeLedgerHold | null;
  pendingPhase?: string | null;
  pendingStartedAt?: number | null;
  partialImageUrl?: string | null;
  error?: string;
  /** Structured error state for the inline node card (020, wp2). */
  errorInfo?: import("../lib/nodeErrorInfo").NodeErrorInfo | null;
  elapsed?: number;
  reasoningEffort?: "none" | "low" | "medium" | "high" | "xhigh" | "max";
  webSearchCalls?: number;
  model?: string | null;
  size?: string | null;
  /** Per-node provider override written by branch variants (settingsPatch). */
  provider?: string | null;
  referenceImages?: string[];
  video?: { duration?: number; resolution?: string; aspectRatio?: string; topic?: string } | null;
  videoContinuity?: VideoContinuityLineage | null;
};

export type GraphNode = FlowNode<ImageNodeData>;
export type GraphEdge = FlowEdge;

export type GraphHistoryEntry = import("../lib/nodeHistory").GraphSnapshotEntry;

export type ToastEntry = { message: string; error: boolean; id: number; createdAt: number };
export type ToastState = ToastEntry | null;
export type ErrorCardEntry = { code: ImaErrorCode; cardKey?: string; cta?: "reauth" | "reload" | "retry" | "dismiss"; fallbackMessage?: string; id: number; createdAt: number };
export type ComposeSheetTab = "prompt" | "controls" | "library";

export type TrashPendingEntry = { filename: string; trashId: string; item: GenerateItem };

/** What the Undo toast would bring back. `batch` lists every entry of a bulk trash (the first one is also the top-level fields), so one Undo restores them all. */
export type TrashPendingState = (TrashPendingEntry & {
  expiresAt: number;
  batch?: readonly TrashPendingEntry[];
}) | null;

export type CustomSizeConfirmState = {
  requestedW: number;
  requestedH: number;
  adjustedW: number;
  adjustedH: number;
  reasons: CustomSizeAdjustmentReason[];
  continuation:
    | { kind: "classic" }
    | { kind: "multimode" }
    | { kind: "node"; clientId: ClientNodeId }
    | { kind: "node-in-place"; clientId: ClientNodeId }
    | { kind: "node-variation"; clientId: ClientNodeId };
} | null;

export type MetadataRestoreState = {
  filename: string;
  image: string;
  metadata: EmbeddedGenerationMetadata;
  source: "xmp" | "png-comment" | string;
  targetNodeId?: ClientNodeId | null;
} | null;

export type MultimodeSequenceState = {
  sequenceId: string;
  requestId: string;
  requested: number;
  returned: number;
  images: GenerateItem[];
  partials: Array<{ image: string; index?: number | null }>;
  status: MultimodeSequenceStatus;
  elapsed?: string;
  error?: string | null;
};

export type GenerationDefaults = Partial<{
  provider: Provider;
  comfyWorkflow: string | null;
  comfyVideoWorkflow: string | null;
  imageToolModel: ImageToolModel | null;
  quality: Quality;
  sizePreset: SizePreset;
  customW: number;
  customH: number;
  grokAspectRatio: string;
  grokResolution: "1k" | "1.5k" | "2k";
  format: Format;
  moderation: Moderation;
  count: Count;
  multimode: boolean;
  multimodeMaxImages: Count;
  promptMode: "auto" | "direct";
  prompt: string;
  negativePrompt: string;
  insertedPrompts: InsertedPrompt[];
}>;
