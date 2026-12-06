import type { HoldDismissOrigin } from "../../../shared/run/holdDismissal";
import type { LibraryViewSlice } from "./storeLibraryView";
import type { HomeViewSlice } from "./storeHomeView";
import type { ClassicHold } from "../lib/classicHold";
import type { AnewAsk } from "../lib/runPlanDialogModel";
import type { ImageToolModel } from "../types";
import type { ModelCapability } from "../../../shared/capability/schema";
import type { CanvasExportBackground, HexColor } from "../types/canvas";
import type {
  Count,
  Format,
  GenerateItem,
  ImageModel,
  Moderation,
  Provider,
  Quality,
  SettingsSection,
  SizePreset,
  UIMode,
  LibraryTab,
  VideoResolutionUI,
  VideoContinuityLineage,
  HistoryStripLayout,
} from "../types";
import type { NaiOptions, NaiOptionOverrides } from "../lib/naiOptions";
import type { HistoryCursor, SessionSummary, PromptItem, PromptFolder } from "../lib/api";
import type { ClientNodeId } from "../lib/graph";
import type { ImaErrorCode } from "../lib/errorCodes";
import type { NodeBatchMode } from "../lib/nodeBatch";
import type { ReasoningEffort } from "../lib/reasoning";
import type { GalleryShortcutAction } from "../lib/galleryShortcuts";
import type { WorkspaceProfile } from "../lib/workspaceProfile";
import type { Locale } from "../i18n";
import type { ReferenceTraySlice, TrayItem } from "../lib/referenceTray";
import type {
  GalleryScope, AssetItem, AssetFolder, AssetsFilters,
  PersistedInFlight, InsertedPrompt, GraphSaveReason, GraphNode, GraphEdge,
  GraphHistoryEntry, ToastEntry, ToastState, ErrorCardEntry, ComposeSheetTab,
  TrashPendingState, CustomSizeConfirmState, MetadataRestoreState, MultimodeSequenceState,
} from "./storeDomainTypes";
export type * from "./storeDomainTypes";

export type AppState = ReferenceTraySlice & LibraryViewSlice & HomeViewSlice & {
  // Element-mention catalog (110): full AssetItem records upserted
  // on selection so tray chips survive a fresh store; missing ids block
  // generation until removed or re-synced.
  elementCatalog: AssetItem[] | null;
  missingElementIds: string[];
  addElementFromMention: (asset: AssetItem) => TrayItem | null;
  syncElementCatalog: (records: AssetItem[]) => void;
  /** Cross-surface "open this asset's detail" request (e.g. element node
   * double-click on the canvas). AssetsWorkspace consumes and clears it. */
  pendingAssetDetailId: string | null;
  /** The asset the last successful delete removed; the shelf tab drops a kept copy of it. */
  lastDeletedAssetId: string | null;
  assets: AssetItem[];
  assetsFolders: AssetFolder[];
  addElementId: (id: string) => void;
  removeElementId: (id: string) => void;
  assetsTags: string[];
  assetsLoading: boolean;
  assetsLoadError: boolean;
  assetsCursor: string | null;
  assetsFilters: AssetsFilters;
  assetGenPrompt: string;
  assetGenBackground: import("../types").AssetGenBackgroundPreset;
  assetGenProvider: Provider;
  assetGenKind: "image" | "video";
  assetGenVideoDuration: number;
  assetGenVideoResolution: "480p" | "720p";
  assetGenVideoAspect: "1:1" | "16:9" | "9:16";
  setAssetGenVideoDuration: (v: number) => void;
  setAssetGenVideoResolution: (v: "480p" | "720p") => void;
  setAssetGenVideoAspect: (v: "1:1" | "16:9" | "9:16") => void;
  assetGenItems: GenerateItem[];
  assetGenSaveFailures: string[];
  assetGenLastError: string | null;
  /** The error is the "completion unknown" tracking warning, not a failure: no settings hint applies. */
  assetGenLastErrorUnconfirmed: boolean;
  setAssetGenLastError: (v: string | null) => void;
  keyingTarget: GenerateItem | null;
  setKeyingTarget: (item: GenerateItem | null) => void;
  vectorizeTarget: GenerateItem | null;
  setVectorizeTarget: (item: GenerateItem | null) => void;
  /** The result the layers panel is open for (Seedream 5.5 layer decomposition), or null. */
  addAssetGenDerivedItem: (item: GenerateItem) => void;
  selectedProjectId: string | null;
  setSelectedProject: (id: string | null) => void;
  loadAssetFolders: () => Promise<void>;
  retryAssetGenSave: (requestId: string) => Promise<void>;
  setAssetGenPrompt: (v: string) => void;
  setAssetGenBackground: (v: import("../types").AssetGenBackgroundPreset) => void;
  setAssetGenProvider: (v: Provider) => void;
  setAssetGenKind: (v: "image" | "video") => void;
  generateAssetGen: () => Promise<void>;
  loadAssets: (reset?: boolean) => Promise<void>;
  loadMoreAssets: () => Promise<void>;
  setAssetsFilters: (patch: Partial<AssetsFilters>) => void;
  saveToAssets: (item: GenerateItem) => Promise<boolean>;
  updateAssetItem: (id: string, patch: { name?: string; folderId?: string | null; notes?: string; tags?: string[]; metadata?: Record<string, unknown> }) => Promise<boolean>;
  deleteAssetItem: (id: string) => Promise<boolean>;
  createAssetFolder: (name: string, parentId?: string | null) => Promise<boolean>;
  renameAssetFolder: (id: string, name: string) => Promise<boolean>;
  moveAssetFolder: (id: string, parentId: string | null) => Promise<boolean>;
  deleteAssetFolder: (id: string) => Promise<boolean>;
  provider: Provider;
  imageToolModel: ImageToolModel | null;
  quality: Quality;
  sizePreset: SizePreset;
  customW: number;
  customH: number;
  grokAspectRatio: string;
  grokResolution: "1k" | "1.5k" | "2k";
  format: Format;
  outputCompression?: number | null; partialPreview?: boolean;
  imageLaneControls?: { outputCompression: boolean; partialImages: number; batchN: boolean };
  moderation: Moderation;
  imageModel: ImageModel;
  reasoningEffort: ReasoningEffort;
  /** False while the user has not picked an effort: the value then follows the current lane's default (defaultReasoningEffortFor). */
  reasoningEffortChosen: boolean;
  webSearchEnabled: boolean;
  count: Count;
  multimode: boolean;
  multimodeMaxImages: Count;
  multimodeSequences: Record<string, MultimodeSequenceState>;
  activeFlightIds: Set<string>;
  multimodePreviewFlightId: string | null;
  promptMode: "auto" | "direct";
  prompt: string;
  negativePrompt: string;
  /** Sparse: only the NovelAI fields the user explicitly changed (020). */
  naiOptionOverrides: NaiOptionOverrides;
  /** Display defaults from /api/capabilities; null until it answers. */
  naiServerDefaults: NaiOptionOverrides | null;
  referenceLimit: number;
  /** Per (lane, model, renderer) capabilities from /api/capabilities/models; null until it answers or when it cannot. */
  modelCapabilities: readonly ModelCapability[] | null;
  providerUrlReference: string | null;
  canvasReferenceImage: string | null;
  syncCapabilities: () => Promise<void>;
  addReferences: (files: File[]) => Promise<void>;
  addReferenceDataUrl: (dataUrl: string) => void;
  removeReference: (index: number) => void;
  clearReferences: () => void;
  setProviderUrlReference: (url: string | null) => void;
  useCurrentAsReference: () => Promise<void>;
  useImageAsReference: (item: GenerateItem) => Promise<void>;
  attachCanvasVersionReference: (item: GenerateItem, overrideSource?: string) => Promise<void>;
  activeGenerations: number;
  unseenGeneratedCount: number;
  inFlight: PersistedInFlight[];
  cancelInFlightJob: (requestId: string) => Promise<void>;
  startInFlightPolling: () => void;
  reconcileInflight: () => Promise<void>;
  /** Classic requests whose outcome is in doubt, as the ledger has them (see store/storeClassicHold.ts). */
  classicHolds: ClassicHold[];
  refreshClassicHolds: () => Promise<void>;
  noteClassicFailure: (error: unknown, requestId: string) => boolean;
  reconcileClassicHold: (attemptId: string) => Promise<void>;
  generateClassicAnew: (attemptId: string, ask?: AnewAsk) => Promise<void>;
  /** The create form's requests in doubt, read from the ledger's runs (the same two verbs as the classic ones; store/storeFormRun.ts). */
  refreshTemplateHolds: () => Promise<void>;
  reconcileTemplateHold: (attemptId: string) => Promise<void>;
  generateTemplateAnew: (attemptId: string, ask?: AnewAsk) => Promise<void>;
  /**
   * "Remove from the list of things to check" for the requests these attempts stand for (store/storeHoldDismiss.ts): asks the server what
   * would be covered, asks the user, writes exactly that. `skipped` is how many rows the caller left out because they are being checked.
   */
  /** Undoes the last dismissal while its toast is up (store/storeHoldDismiss.ts). */
  undoHoldDismissal: () => Promise<void>;
  dismissHolds: (attemptIds: readonly string[], origin: HoldDismissOrigin, skipped?: number) => Promise<void>;
  /** The side sheet that lists everything waiting on the user's check (components/hold/HoldCenter.tsx). */
  holdCenterOpen: boolean;
  openHoldCenter: () => void;
  closeHoldCenter: () => void;
  runClassicAnew: (kind: "generate" | "multimode", payload: Record<string, unknown>, supersedesAttemptIds: readonly string[]) => Promise<void>;
  reconcileGraphPending: () => Promise<void>;
  syncFromStorage: () => void;
  currentImage: GenerateItem | null;
  /** Session only: the file of the result the create screen may show (see createVisibleImage.ts). */
  createResultFilename: string | null;
  lastHistorySelectedAt: number;
  applyMergedCanvasImage: (item: GenerateItem) => void;
  addGeneratedHistoryItem: (item: GenerateItem, options?: { select?: boolean }) => Promise<void>;
  history: GenerateItem[];
  /** Unset before the first read means idle; the store initializer stays shared with older callers. */
  historyLoadStatus?: "idle" | "loading" | "error";
  historyNextCursor: HistoryCursor | null;
  historyLoadingOlder: boolean;
  favoriteHistoryNextCursor: HistoryCursor | null;
  favoriteHistoryLoadingOlder: boolean;
  loadedHistoryRetainLimit: number;
  loadOlderHistory: () => Promise<void>;
  loadFavoriteHistory: () => Promise<void>;
  loadOlderFavoriteHistory: () => Promise<void>;
  trashPending: TrashPendingState;
  toast: ToastState;
  toastLog: ToastEntry[];
  customSizeConfirm: CustomSizeConfirmState;
  metadataRestore: MetadataRestoreState;
  readDroppedImageMetadata: (file: File, targetNodeId?: ClientNodeId | null) => Promise<boolean>;
  applyMetadataRestore: () => void;
  cancelMetadataRestore: () => void;
  addMetadataRestoreAsReference: () => void;
  rightPanelOpen: boolean;
  toggleRightPanel: () => void;
  composeSheetOpen: boolean;
  composeSheetTab: ComposeSheetTab;
  openComposeSheet: (tab?: ComposeSheetTab) => void;
  setComposeSheetTab: (tab: ComposeSheetTab) => void;
  closeComposeSheet: () => void;
  galleryScope: GalleryScope;
  galleryDefaultScope: GalleryScope;
  setGalleryScope: (scope: GalleryScope) => void;
  setGalleryDefaultScope: (scope: GalleryScope) => void;

  settingsOpen: boolean;
  activeSettingsSection: SettingsSection;
  readinessPopupOpen: boolean;
  openSettings: (section?: SettingsSection) => void;
  closeSettings: () => void;
  toggleSettings: () => void;
  setActiveSettingsSection: (section: SettingsSection) => void;
  openReadinessPopup: () => void;
  closeReadinessPopup: () => void;

  uiMode: UIMode;
  setUIMode: (m: UIMode) => void;
  libraryTab: LibraryTab;
  setLibraryTab: (tab: LibraryTab) => void;

  historyStripLayout: HistoryStripLayout;
  setHistoryStripLayout: (layout: HistoryStripLayout) => void;

  locale: Locale;
  setLocale: (l: Locale) => void;

  graphNodes: GraphNode[];
  graphEdges: GraphEdge[];
  setGraphNodes: (n: GraphNode[]) => void;
  setGraphEdges: (e: GraphEdge[]) => void;
  graphHistoryPast: GraphHistoryEntry[];
  graphHistoryFuture: GraphHistoryEntry[];
  recordGraphHistory: (label: string) => void;
  undoGraph: () => boolean;
  redoGraph: () => boolean;
  nodeSelectionMode: boolean;
  nodeBatchRunning: boolean;
  nodeBatchStopping: boolean;
  /** A run of a node with the nodes it depends on (upstream / dirty). `requestId` is empty while it is being prepared. */
  nodeRunPlan: { requestId: string; target: ClientNodeId; mode: "upstream" | "dirty"; stopping: boolean } | null;
  runNodePlan: (clientId: ClientNodeId, mode: "upstream" | "dirty") => Promise<void>;
  runNodeScoped: (ids: readonly ClientNodeId[], mode: "upstream" | "dirty", reuse: "never" | "if-same-input", upstreamReuse?: "never" | "if-same-input") => Promise<void>;
  /** Re-runs only the failed cells of a node's batch; opens the plan confirm dialog again. */
  retryFailedBatchCells: (clientId: ClientNodeId) => Promise<void>;
  cancelNodeRunPlan: () => Promise<void>;
  toggleNodeSelectionMode: () => void;
  selectAllGraphNodes: () => void;
  selectNodeGraph: (clientId: ClientNodeId, additive: boolean) => void;
  clearNodeSelection: () => void;
  runNodeBatch: (mode: NodeBatchMode, ids?: readonly string[]) => Promise<void>;
  cancelNodeBatch: () => void;
  addRootNode: () => ClientNodeId;
  createRootNodeFromHistoryItem: (item: GenerateItem) => ClientNodeId;
  addChildNode: (parentClientId: ClientNodeId) => ClientNodeId;
  addSiblingNode: (sourceClientId: ClientNodeId) => ClientNodeId;
  duplicateBranchRoot: (sourceClientId: ClientNodeId) => ClientNodeId;
  addChildNodeAt: (
    parentClientId: ClientNodeId,
    position: { x: number; y: number },
    sourceHandle?: string | null,
  ) => ClientNodeId;
  connectNodes: (
    sourceClientId: ClientNodeId,
    targetClientId: ClientNodeId,
    sourceHandle?: string | null,
    targetHandle?: string | null,
  ) => void;
  updateNodePrompt: (clientId: ClientNodeId, prompt: string) => void;
  addNodeReferences: (clientId: ClientNodeId, files: File[]) => Promise<void>;
  addNodeReferenceDataUrl: (clientId: ClientNodeId, dataUrl: string) => void;
  addNodeReferenceFromUrl: (clientId: ClientNodeId, src: string, filename?: string) => Promise<void>;
  removeNodeReference: (clientId: ClientNodeId, index: number) => void;
  clearNodeReferences: (clientId: ClientNodeId) => void;
  generateNode: (clientId: ClientNodeId) => Promise<void>;
  generateNodeInPlace: (clientId: ClientNodeId) => Promise<void>;
  generateNodeVariation: (clientId: ClientNodeId, sizeOverride?: string) => Promise<void>;
  runGenerateNode: (clientId: ClientNodeId, sizeOverride?: string) => Promise<void>;
  runGenerateNodeInPlace: (
    clientId: ClientNodeId,
    options?: {
      sizeOverride?: string;
      parentServerNodeIdOverride?: string | null;
      suppressToast?: boolean;
      supersedesAttemptId?: string;
    },
  ) => Promise<string | null>;
  /** Looks again at a node whose earlier generation is in doubt (reads only; never generates). */
  reconcileNodeHold: (clientId: ClientNodeId) => Promise<void>;
  /** The confirmed decision to generate anew over an attempt that may have been billed. */
  generateNodeAnew: (clientId: ClientNodeId) => Promise<void>;
  deleteNode: (clientId: ClientNodeId) => void;
  deleteNodes: (clientIds: ClientNodeId[]) => void;
  disconnectEdge: (edgeId: string) => void;
  disconnectEdges: (edgeIds: string[]) => void;

  sessions: SessionSummary[];
  activeSessionId: string | null;
  activeSessionGraphVersion: number | null;
  loadedSessionGraphId: string | null;
  sessionLoading: boolean;
  loadSessions: () => Promise<void>;
  switchSession: (id: string) => Promise<void>;
  createAndSwitchSession: (title?: string) => Promise<void>;
  renameCurrentSession: (title: string) => Promise<void>;
  deleteSessionById: (id: string) => Promise<void>;
  scheduleGraphSave: () => void;
  flushGraphSave: (reason?: GraphSaveReason) => Promise<void>;

  setProvider: (p: Provider) => void;
  /**
   * Selected comfy workflow id.
   *
   * Separate from imageModel because that field is a literal union generated
   * from the static registry, and a user-registered workflow id can never be a
   * member of it.
   */
  comfyWorkflow?: string | null;
  /**
   * Selected comfy VIDEO workflow id.
   *
   * Kept apart from videoModelSelected because that field is normalized through
   * normalizeVideoModelValue, which only recognizes Grok ids and rewrites
   * anything else. Widening it would change what every consumer of that
   * normalizer means by "video model".
   */
  comfyVideoWorkflow?: string | null;
  setImageToolModel: (model: ImageToolModel | null) => void;
  setQuality: (q: Quality) => void;
  setSizePreset: (s: SizePreset) => void;
  setCustomSize: (w: number, h: number) => void;
  setGrokAspectRatio: (ar: string) => void;
  setGrokResolution: (r: "1k" | "1.5k" | "2k") => void;
  setFormat: (f: Format) => void;
  setModeration: (m: Moderation) => void;
  setImageModel: (m: ImageModel) => void;
  videoModelSelected: string | false;
  videoDuration: number;
  videoResolution: VideoResolutionUI;
  videoSingleRefMode: "image-to-video" | "reference-to-video";
  videoAspectRatio: string;
  /** Preset voice ids for reference-to-video. Max 3, grok-imagine-video-1.5 only. */
  videoReferenceVoices: string[];
  videoTopic: string;
  videoContinuityLineage: VideoContinuityLineage | null;
  videoProgress: number | null;
  videoStalledByJob?: Readonly<Record<string, boolean>>;
  selectVideoModel: (model?: string) => void;
  setComfyWorkflow: (workflowId: string | null) => void;
  setComfyVideoWorkflow: (workflowId: string | null) => void;
  setVideoDuration: (n: number) => void;
  setVideoResolution: (r: VideoResolutionUI) => void;
  setVideoAspectRatio: (a: string) => void;
  toggleVideoReferenceVoice: (voiceId: string) => void;
  setVideoSingleRefMode: (m: "image-to-video" | "reference-to-video") => void;
  setVideoTopic: (topic: string) => void;
  setVideoContinuityLineage: (lineage: VideoContinuityLineage | null) => void;
  activeVideoRefCount: () => number;
  runVideoGenerate: (nodeId?: string) => Promise<void>;
  /** Runs one Grok Video node (its own request path; the image run engine never plans it). */
  runVideoNode: (nodeId: string) => Promise<void>;
  cancelVideoNode: (nodeId: string) => void;
  cancelLayersNode: (nodeId: string) => Promise<void>;
  /** Looks an open or doubtful layers request up again (reads only). */
  checkLayersNode: (nodeId: string) => Promise<void>;
  /** Hands another file of a split node's result downstream. */
  pickSplitItem: (nodeId: string, filename: string) => void;
  /** Runs one segment node (the cloud segmenter): reads first, starts only when the cloud has nothing for the picture. */
  runSegmentNode: (nodeId: string) => Promise<void>;
  /** Reads an open segmentation again (reads only; it is never started again). */
  checkSegmentNode: (nodeId: string) => Promise<void>;
  /** Hands one cut-out of a segment node downstream: it is copied into the library first (free, local). */
  pickSegmentItem: (nodeId: string, filename: string) => Promise<void>;
  /** Makes the item numbered `index` of a pick node's upstream result the one it hands on (a cut-out is copied into the library first: free, local). Also binds a stale or copied pick again. */
  choosePickItem: (nodeId: string, index: number) => Promise<void>;
  /** Chooses again, on the item each was set to, every pick node that reads this split node and holds a choice its new result no longer matches (one undo step). */
  rebindStalePicks: (upstreamId: string) => Promise<void>;
  animateImage: (filename: string, prompt?: string) => Promise<boolean>;
  setReasoningEffort: (e: ReasoningEffort) => void;
  /** Sets the effort a recorded request or form carried; see applyRequestReasoningEffortImpl. */
  applyRequestReasoningEffort: (e: ReasoningEffort | undefined) => void;
  setNaiOption: <K extends keyof NaiOptions>(key: K, value: NaiOptions[K]) => void;
  resetNaiOptions: () => void;
  setNegativePrompt: (value: string) => void;
  setWebSearchEnabled: (enabled: boolean) => void;
  setCount: (c: Count) => void;
  setMultimode: (enabled: boolean) => void;
  setMultimodeMaxImages: (c: Count) => void;
  generateMultimode: (sizeOverride?: string) => Promise<void>;
  cancelMultimode: () => void;
  setPromptMode: (m: "auto" | "direct") => void;
  setPrompt: (p: string) => void;
  insertedPrompts: InsertedPrompt[];
  insertPromptToComposer: (prompt: InsertedPrompt) => void;
  removeInsertedPromptFromComposer: (id: string) => void;
  moveInsertedPromptInComposer: (id: string, direction: "up" | "down") => void;
  clearInsertedPrompts: () => void;
  selectHistory: (item: GenerateItem) => void;
  showHistorySequence: (sequenceId: string) => void;
  markGeneratedResultsSeen: () => void;
  selectHistoryShortcutTarget: (action: GalleryShortcutAction) => void;
  trashHistoryItem: (item: GenerateItem) => Promise<void>;
  trashHistorySequence: (sequenceId: string) => Promise<void>;
  restorePendingTrash: () => Promise<void>;
  clearPendingTrash: () => void;
  permanentlyDeleteHistoryItemByClick: (item: GenerateItem) => Promise<void>;
  permanentlyDeleteHistoryItemByShortcut: (item: GenerateItem) => Promise<void>;
  removeFromHistory: (filename: string) => void;
  addHistoryItem: (item: GenerateItem) => void;
  importLocalImageToHistory: (file: File) => Promise<GenerateItem | null>;
  generate: () => Promise<void>;
  runGenerate: (sizeOverride?: string) => Promise<void>;
  confirmCustomSizeAdjustment: () => Promise<void>;
  cancelCustomSizeAdjustment: () => void;
  hydrateHistory: () => void;
  showToast: (message: string, error?: boolean) => void;
  dismissToast: (id: number) => void;
  errorCard: ErrorCardEntry | null;
  errorCardLog: ErrorCardEntry[];
  showErrorCard: (code: ImaErrorCode, params?: { fallbackMessage?: string; cardKey?: string; cta?: "reauth" | "reload" | "retry" | "dismiss" }) => void;
  dismissErrorCard: (id?: number) => void;
  getResolvedSize: () => string;

  workspaceProfile: WorkspaceProfile;
  setWorkspaceProfile: (profile: WorkspaceProfile) => void;

  promptBuilderOpen: boolean;
  togglePromptBuilder: () => void;
  storyboardActive: boolean;
  toggleStoryboard: () => void;

  promptLibraryOpen: boolean;
  setPromptLibraryOpen: (open: boolean) => void;
  togglePromptLibrary: () => void;
  promptLibrary: { prompts: PromptItem[]; folders: PromptFolder[] };
  promptLibraryLoading: boolean;
  promptLibraryLoadError?: boolean;
  loadPromptLibrary: () => Promise<void>;
  savePromptToLibrary: (payload: { name?: string; text: string; tags?: string[]; folderId?: string; mode?: "auto" | "direct" }) => Promise<void>;
  deletePromptFromLibrary: (id: string) => Promise<void>;
  togglePromptFavorite: (id: string) => Promise<void>;
  importPromptsToLibrary: (files: File[]) => Promise<void>;
  galleryFavorites: Set<string>;
  toggleGalleryFavorite: (item: GenerateItem) => Promise<boolean | null>;
  browserId: string;

  canvasZoom: number;
  canvasPanX: number;
  canvasPanY: number;
  canvasExportBackground: CanvasExportBackground;
  canvasExportMatteColor: HexColor;
  setCanvasZoom: (zoom: number) => void;
  resetCanvasZoom: () => void;
  setCanvasPan: (x: number, y: number) => void;
  resetCanvasPan: () => void;
  setCanvasExportBackground: (mode: CanvasExportBackground) => void;
  setCanvasExportMatteColor: (color: HexColor) => void;
};

export type StoreSet = (p: Partial<AppState> | ((s: AppState) => Partial<AppState>)) => void;
export type StoreGet = () => AppState;
