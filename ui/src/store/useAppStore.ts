// All localStorage keys this store touches MUST be listed in
// ./persistenceRegistry.ts. The contract test
// tests/settings-persistence-contract.test.ts enforces this invariant.
// Legacy generation-controls contract: GENERATION_DEFAULTS_STORAGE_KEY = "imggen2.generationDefaults".
import { create } from "zustand";
import { defaultReasoningEffortFor } from "../lib/reasoning";
import type { VideoResolutionUI } from "../types";
import { getBrowserId } from "../lib/api";
import { loadCoreSelectionSnapshot, migrateSavedOauthDefaultModel } from "./coreSelectionPersistence";
import {
  GALLERY_DEFAULT_SCOPE_STORAGE_KEY,
  GALLERY_SCOPE_STORAGE_KEY,
} from "./persistenceRegistry";
import { loadSystemLocale, saveLocale } from "../i18n";
import {
  loadRightPanelOpen,
  loadUIMode,
  loadLibraryTab,
  loadHistoryStripLayout,
  loadGalleryScope,
  loadCanvasExportBackground,
  loadReasoningEffort,
  loadSavedReasoningEffort,
  migrateSavedReasoningEffort,
  loadWebSearchEnabled,
  loadVideoDefaults,
  saveVideoDefaults,
  loadGenerationDefaults,
  loadNaiOverrides,
} from "./storePersistence";
import {
  HISTORY_LIMIT,
  DEFAULT_REFERENCE_IMAGE_LIMIT,
} from "./storeHelpers";
import { syncCapabilitiesImpl } from "./storeCapabilitiesImpl";
import { addHistory } from "./storeGraphSave";
import { generateClassicAnewImpl, noteClassicFailureImpl, reconcileClassicHoldImpl, refreshClassicHoldsImpl } from "./storeClassicHold";
import { generateTemplateAnewImpl, reconcileTemplateHoldImpl, refreshTemplateHoldsImpl } from "./storeFormRun";
import { dismissHoldsImpl, undoHoldDismissalImpl } from "./storeHoldDismiss";
import {
  generateMultimodeImpl,
  runGenerateImpl,
} from "./storeGenImpl";
import {
  runVideoGenerateImpl,
  animateImageImpl,
} from "./storeVideoImpl";
import { runVideoNodeImpl, cancelVideoNodeImpl } from "./storeVideoNodeImpl";
import { cancelLayersNodeImpl, checkLayersNodeImpl, pickSplitItemImpl } from "./storeSplitNodeImpl";
import { runSegmentNodeImpl, checkSegmentNodeImpl, pickSegmentItemImpl } from "./storeSegmentNodeImpl";
import { choosePickItemImpl, rebindStalePicksImpl } from "./storePickNodeImpl";
import {
  startInFlightPollingImpl,
  reconcileInflightImpl,
} from "./storeInflightImpl";
import {
  loadOlderHistoryImpl,
  loadFavoriteHistoryImpl,
  loadOlderFavoriteHistoryImpl,
  selectHistoryImpl,
  showHistorySequenceImpl,
  selectHistoryShortcutTargetImpl,
  trashHistoryItemImpl,
  trashHistorySequenceImpl,
  restorePendingTrashImpl,
  permanentlyDeleteHistoryItemImpl,
  removeFromHistoryImpl,
  addHistoryItemImpl,
  importLocalImageToHistoryImpl,
  hydrateHistoryImpl,
} from "./storeHistoryImpl";
import {
  addReferencesImpl,
  addTrayAttachmentsImpl,
  addTrayAttachmentDataUrlImpl,
  addTrayElementImpl,
  syncElementCatalogImpl,
  removeTrayItemImpl,
  removeTrayElementImpl,
  clearTrayImpl,
  addReferenceDataUrlImpl,
  readDroppedImageMetadataImpl,
  applyMetadataRestoreImpl,
  removeReferenceImpl,
  clearReferencesImpl,
  attachCanvasVersionReferenceImpl,
  useCurrentAsReferenceImpl,
  useImageAsReferenceImpl,
} from "./storeReferenceImpl";
import {
  setProviderImpl, setImageToolModelImpl, setQualityImpl, setSizePresetImpl, setCustomSizeImpl,
  setGrokAspectRatioImpl, setGrokResolutionImpl, setFormatImpl, setModerationImpl,
  setImageModelImpl, selectVideoModelImpl, setComfyWorkflowImpl, setComfyVideoWorkflowImpl, activeVideoRefCountImpl,
  setReasoningEffortImpl, applyRequestReasoningEffortImpl, setWebSearchEnabledImpl, setCountImpl,
  setMultimodeImpl, setMultimodeMaxImagesImpl, setPromptModeImpl, setPromptImpl,
  setNegativePromptImpl, setNaiOptionImpl, resetNaiOptionsImpl,
  getResolvedSizeImpl,
} from "./storeSettingsImpl";
import {
  insertPromptToComposerImpl, removeInsertedPromptFromComposerImpl,
  moveInsertedPromptInComposerImpl, clearInsertedPromptsImpl,
  loadPromptLibraryImpl, savePromptToLibraryImpl, deletePromptFromLibraryImpl,
  togglePromptFavoriteImpl, importPromptsToLibraryImpl, toggleGalleryFavoriteImpl,
} from "./storePromptImpl";
import {
  generateImpl, cancelMultimodeImpl, confirmCustomSizeAdjustmentImpl,
} from "./storeGenerateEntryImpl";
import {
  cancelInFlightJobImpl, syncFromStorageImpl, applyMergedCanvasImageImpl,
  addMetadataRestoreAsReferenceImpl,
  toggleRightPanelImpl, setGalleryScopeImpl, setGalleryDefaultScopeImpl,
  setUIModeImpl, setLibraryTabImpl, setHistoryStripLayoutImpl,
  showToastImpl, dismissToastImpl, showErrorCardImpl, dismissErrorCardImpl,
  setCanvasPanImpl,
  setCanvasExportBackgroundImpl, setCanvasExportMatteColorImpl,
} from "./storeUIImpl";
import { createAssetSlice } from "./storeAssetSlice";
import { createGraphSlice } from "./storeGraphSlice";
import { createLibraryViewSlice } from "./storeLibraryView";
import { createHomeViewSlice } from "./storeHomeView";

export type { GalleryScope, ComposeSheetTab, ImageNodeStatus, ImageNodeData, GraphNode, GraphEdge, MultimodeSequenceState, AssetItem, AssetFolder, AssetsFilters } from "./storeTypes";
export { flushGraphSaveBeacon, selectCurrentSessionId } from "./storeGraphSave";
import type { AppState } from "./storeTypes";
import { effectiveReferenceLimit } from "../lib/referenceLimits";
import { activeCapabilityOf } from "../lib/capabilityFacts";
import { physicalVideoSourceCount as countPhysicalVideoSources } from "../lib/referenceTray";
const storedGenerationDefaults = loadGenerationDefaults();
const storedVideoDefaults = loadVideoDefaults();
migrateSavedOauthDefaultModel();
const initialSelection = loadCoreSelectionSnapshot();
migrateSavedReasoningEffort();

export const useAppStore = create<AppState>((set, get, store) => ({
  ...createLibraryViewSlice(set, get, store),
  ...createHomeViewSlice(set, get, store),
  ...createAssetSlice(set, get, initialSelection.provider),
  ...initialSelection,
  imageToolModel: storedGenerationDefaults.imageToolModel ?? null,
  quality: storedGenerationDefaults.quality ?? "medium",
  sizePreset: storedGenerationDefaults.sizePreset ?? "1024x1024",
  customW: storedGenerationDefaults.customW ?? 1920,
  customH: storedGenerationDefaults.customH ?? 1088,
  grokAspectRatio: storedGenerationDefaults.grokAspectRatio ?? "1:1",
  grokResolution: storedGenerationDefaults.grokResolution ?? "1k",
  format: storedGenerationDefaults.format ?? "png",
  moderation: storedGenerationDefaults.moderation ?? "low",
  count: storedGenerationDefaults.count ?? 1,
  multimode: storedGenerationDefaults.multimode ?? false,
  multimodeMaxImages: storedGenerationDefaults.multimodeMaxImages ?? 4,
  multimodeSequences: {},
  activeFlightIds: new Set(),
  multimodePreviewFlightId: null,
  promptMode: storedGenerationDefaults.promptMode ?? "auto",
  prompt: storedGenerationDefaults.prompt ?? "",
  negativePrompt: storedGenerationDefaults.negativePrompt ?? "",
  naiOptionOverrides: loadNaiOverrides(),
  naiServerDefaults: null,
  insertedPrompts: storedGenerationDefaults.insertedPrompts ?? [],
  trayItems: [],
  nextAttachmentOrdinal: 1,
  retiredTags: {},
  elementCatalog: null,
  missingElementIds: [],
  pendingAssetDetailId: null,
  lastDeletedAssetId: null,
  referenceImages: [],
  selectedElementIds: [],
  referenceLimit: DEFAULT_REFERENCE_IMAGE_LIMIT,
  modelCapabilities: null,
  activeReferenceLimit: () => effectiveReferenceLimit({
    provider: get().provider,
    serverLimit: get().referenceLimit,
    videoModelSelected: Boolean(get().videoModelSelected),
    capability: activeCapabilityOf(get()),
  }),
  providerUrlReference: null,
  canvasReferenceImage: null,
  physicalVideoSourceCount: () => countPhysicalVideoSources(get().trayItems),

  // Workspace Profile
  workspaceProfile: ((): import("../lib/workspaceProfile").WorkspaceProfile => {
    try { const v = localStorage.getItem("imggen2.workspaceProfile"); return v === "prompt-studio" ? "prompt-studio" : "default"; } catch { return "default"; }
  })(),

  // Prompt Builder panel
  promptBuilderOpen: false,
  storyboardActive: false,

  // Prompt Library state (0.23)
  promptLibraryOpen: false,
  promptLibrary: { prompts: [], folders: [] },
  promptLibraryLoading: false,
  galleryFavorites: new Set(),
  browserId: getBrowserId(),

  // Canvas Mode state (0.24)
  canvasZoom: 1,
  canvasPanX: 0,
  canvasPanY: 0,
  canvasExportBackground: loadCanvasExportBackground().mode,
  canvasExportMatteColor: loadCanvasExportBackground().matteColor,

  syncCapabilities: () => syncCapabilitiesImpl(set),
  addTrayAttachments: async (inputs) => addTrayAttachmentsImpl(inputs, set, get),
  addTrayAttachmentDataUrl: (dataUrl, origin) => addTrayAttachmentDataUrlImpl(dataUrl, origin, set, get),
  addTrayElement: (elementId) => addTrayElementImpl(elementId, set, get),
  addElementFromMention: (asset) => addTrayElementImpl(asset.id, set, get, asset),
  syncElementCatalog: (records) => syncElementCatalogImpl(records, set, get),
  removeTrayItem: (tokenId) => removeTrayItemImpl(tokenId, set, get),
  clearTray: () => clearTrayImpl(set, get),
  addElementId: (id) => { addTrayElementImpl(id, set, get); },
  removeElementId: (id) => removeTrayElementImpl(id, set, get),
  addReferences: (files) => addReferencesImpl(files, set, get),
  addReferenceDataUrl: (dataUrl) => addReferenceDataUrlImpl(dataUrl, set, get),
  metadataRestore: null,
  readDroppedImageMetadata: (file, targetNodeId = null) => readDroppedImageMetadataImpl(file, targetNodeId, set, get),
  applyMetadataRestore: () => applyMetadataRestoreImpl(set, get),
  cancelMetadataRestore: () => set({ metadataRestore: null }),
  addMetadataRestoreAsReference: () => addMetadataRestoreAsReferenceImpl(set, get),
  removeReference: (index) => removeReferenceImpl(index, set, get),
  setProviderUrlReference: (url) => set({ providerUrlReference: url }),
  clearReferences: () => clearReferencesImpl(set, get),
  attachCanvasVersionReference: (item, overrideSource) => attachCanvasVersionReferenceImpl(item, set, get, overrideSource),
  useCurrentAsReference: () => useCurrentAsReferenceImpl(set, get),
  useImageAsReference: (item) => useImageAsReferenceImpl(item, set, get),
  activeGenerations: 0,
  unseenGeneratedCount: 0,
  inFlight: [],
  cancelInFlightJob: (requestId) => cancelInFlightJobImpl(requestId, set, get),
  startInFlightPolling: () => {
    startInFlightPollingImpl(set, get);
  },
  reconcileInflight: async () => {
    await reconcileInflightImpl(set, get);
  },
  classicHolds: [],
  refreshClassicHolds: () => refreshClassicHoldsImpl(set, get),
  noteClassicFailure: (error, requestId) => noteClassicFailureImpl(error, requestId, set, get),
  reconcileClassicHold: (attemptId) => reconcileClassicHoldImpl(attemptId, set, get),
  generateClassicAnew: (attemptId, ask) => generateClassicAnewImpl(attemptId, get, ask),
  refreshTemplateHolds: () => refreshTemplateHoldsImpl(set, get),
  reconcileTemplateHold: (attemptId) => reconcileTemplateHoldImpl(attemptId, set, get),
  generateTemplateAnew: (attemptId, ask) => generateTemplateAnewImpl(attemptId, set, get, ask),
  undoHoldDismissal: () => undoHoldDismissalImpl(set, get),
  dismissHolds: (attemptIds, origin, skipped) => dismissHoldsImpl(attemptIds, origin, set, get, undefined, skipped),
  holdCenterOpen: false,
  openHoldCenter: () => set({ holdCenterOpen: true }),
  closeHoldCenter: () => set({ holdCenterOpen: false }),
  runClassicAnew: (kind, payload, supersedesAttemptIds) => (kind === "multimode"
    ? generateMultimodeImpl(undefined, set, get, { payload, supersedesAttemptIds })
    : runGenerateImpl(undefined, set, get, { payload, supersedesAttemptIds })),
  syncFromStorage: () => syncFromStorageImpl(set, get),
  currentImage: null,
  createResultFilename: null,
  lastHistorySelectedAt: 0,
  applyMergedCanvasImage: (item) => applyMergedCanvasImageImpl(item, set),
  addGeneratedHistoryItem: async (item, options) => {
    await addHistory(item, set, get, options);
  },
  history: [],
  historyNextCursor: null,
  historyLoadingOlder: false,
  favoriteHistoryNextCursor: null,
  favoriteHistoryLoadingOlder: false,
  loadedHistoryRetainLimit: HISTORY_LIMIT,
  loadOlderHistory: async () => loadOlderHistoryImpl(set, get),
loadFavoriteHistory: async () => loadFavoriteHistoryImpl(set, get),
loadOlderFavoriteHistory: async () => loadOlderFavoriteHistoryImpl(set, get),
trashPending: null,
  toast: null,
  toastLog: [],
  customSizeConfirm: null,
  errorCard: null,
  errorCardLog: [],
  rightPanelOpen: loadRightPanelOpen(),
  toggleRightPanel: () => toggleRightPanelImpl(set, get),
  composeSheetOpen: false,
  composeSheetTab: "prompt",
  openComposeSheet: (tab = "prompt") => set({ composeSheetOpen: true, composeSheetTab: tab }),
  setComposeSheetTab: (tab) => set({ composeSheetTab: tab }),
  closeComposeSheet: () => set({ composeSheetOpen: false }),
  galleryScope: loadGalleryScope(GALLERY_SCOPE_STORAGE_KEY),
  galleryDefaultScope: loadGalleryScope(GALLERY_DEFAULT_SCOPE_STORAGE_KEY),
  setGalleryScope: (scope) => setGalleryScopeImpl(scope, set),
  setGalleryDefaultScope: (scope) => setGalleryDefaultScopeImpl(scope, set),

  reasoningEffort: loadReasoningEffort(initialSelection.provider),
  reasoningEffortChosen: loadSavedReasoningEffort() !== null,
  webSearchEnabled: loadWebSearchEnabled(),

  settingsOpen: false,
  activeSettingsSection: "account",
  readinessPopupOpen: false,
  openSettings: (section = "account") =>
    set({ settingsOpen: true, activeSettingsSection: section }),
  closeSettings: () => set({ settingsOpen: false }),
  toggleSettings: () => set((s) => ({ settingsOpen: !s.settingsOpen, activeSettingsSection: s.settingsOpen ? s.activeSettingsSection : "account" })),
  setActiveSettingsSection: (section) => set({ activeSettingsSection: section }),
  openReadinessPopup: () => set({ readinessPopupOpen: true }),
  closeReadinessPopup: () => set({ readinessPopupOpen: false }),

  uiMode: loadUIMode(),
  setUIMode: (m) => setUIModeImpl(m, set),
  libraryTab: loadLibraryTab(),
  setLibraryTab: (tab) => setLibraryTabImpl(tab, set),

  historyStripLayout: loadHistoryStripLayout(),
  setHistoryStripLayout: (layout) => setHistoryStripLayoutImpl(layout, set),

  locale: loadSystemLocale(),
  setLocale: (l) => {
    saveLocale(l);
    set({ locale: l });
  },

  ...createGraphSlice(set, get),
  setProvider: (provider) => setProviderImpl(provider, set, get),
  setImageToolModel: (model) => setImageToolModelImpl(model, set, get),
  setQuality: (quality) => setQualityImpl(quality, set, get),
  setSizePreset: (sizePreset) => setSizePresetImpl(sizePreset, set),
  setCustomSize: (w, h) => setCustomSizeImpl(w, h, set, get),
  setGrokAspectRatio: (grokAspectRatio) => setGrokAspectRatioImpl(grokAspectRatio, set),
  setGrokResolution: (grokResolution) => setGrokResolutionImpl(grokResolution, set),
  setFormat: (format) => setFormatImpl(format, set),
  setModeration: (moderation) => setModerationImpl(moderation, set),
  setImageModel: (imageModel) => setImageModelImpl(imageModel, set, get),
  videoDuration: storedVideoDefaults.duration,
  videoResolution: storedVideoDefaults.resolution as VideoResolutionUI,
  videoSingleRefMode: storedVideoDefaults.singleRefMode,
  videoAspectRatio: storedVideoDefaults.aspectRatio,
  // Not persisted with the other video defaults on purpose: a voice belongs to the
  // scene being written, and reviving yesterday's cast on a fresh prompt would be a
  // surprise the user has to notice and undo.
  videoReferenceVoices: [],
  videoTopic: "",
  videoContinuityLineage: null,
  videoProgress: null,
  selectVideoModel: (model) => selectVideoModelImpl(model, set, get),
  setComfyWorkflow: (workflowId) => setComfyWorkflowImpl(workflowId, set, get),
  setComfyVideoWorkflow: (workflowId) => setComfyVideoWorkflowImpl(workflowId, set, get),
  setVideoDuration: (videoDuration) => { set({ videoDuration }); saveVideoDefaults({ duration: videoDuration }); },
  setVideoResolution: (videoResolution) => { set({ videoResolution }); saveVideoDefaults({ resolution: videoResolution }); },
  setVideoAspectRatio: (videoAspectRatio) => { set({ videoAspectRatio }); saveVideoDefaults({ aspectRatio: videoAspectRatio }); },
  toggleVideoReferenceVoice: (voiceId) => {
    const current = get().videoReferenceVoices;
    const next = current.includes(voiceId)
      ? current.filter((id) => id !== voiceId)
      // xAI refuses a fourth voice with 400 "Too many reference audio clips". Stopping
      // here keeps the prompt's <AUDIO_n> tags matching what was actually sent.
      : current.length >= 3 ? current : [...current, voiceId];
    set({ videoReferenceVoices: next });
  },
  setVideoSingleRefMode: (videoSingleRefMode) => { set({ videoSingleRefMode }); saveVideoDefaults({ singleRefMode: videoSingleRefMode }); },
  setVideoTopic: (videoTopic) => set({ videoTopic }),
  setVideoContinuityLineage: (videoContinuityLineage) => set({ videoContinuityLineage }),
  activeVideoRefCount: () => activeVideoRefCountImpl(get),
  runVideoGenerate: async (nodeId) => {
    await runVideoGenerateImpl(nodeId, set, get);
  },
  runVideoNode: async (nodeId) => { await runVideoNodeImpl(nodeId, set, get); },
  cancelVideoNode: (nodeId) => cancelVideoNodeImpl(nodeId, get),
  cancelLayersNode: async (nodeId) => { await cancelLayersNodeImpl(nodeId, get); },
  checkLayersNode: async (nodeId) => { await checkLayersNodeImpl(nodeId, set, get); },
  pickSplitItem: (nodeId, filename) => pickSplitItemImpl(nodeId, filename, set, get),
  runSegmentNode: async (nodeId) => { await runSegmentNodeImpl(nodeId, set, get); },
  checkSegmentNode: async (nodeId) => { await checkSegmentNodeImpl(nodeId, set, get); },
  pickSegmentItem: async (nodeId, filename) => { await pickSegmentItemImpl(nodeId, filename, set, get); },
  choosePickItem: async (nodeId, index) => { await choosePickItemImpl(nodeId, index, set, get); },
  rebindStalePicks: async (upstreamId) => { await rebindStalePicksImpl(upstreamId, set, get); },
  animateImage: async (filename, prompt) => {
    return animateImageImpl(filename, prompt, set, get);
  },
  setReasoningEffort: (reasoningEffort) => setReasoningEffortImpl(reasoningEffort, set),
  applyRequestReasoningEffort: (reasoningEffort) => applyRequestReasoningEffortImpl(reasoningEffort, set, get),
  setWebSearchEnabled: (webSearchEnabled) => setWebSearchEnabledImpl(webSearchEnabled, set),
  setCount: (count) => setCountImpl(count, set),
  setMultimode: (enabled) => setMultimodeImpl(enabled, set, get),
  setMultimodeMaxImages: (count) => setMultimodeMaxImagesImpl(count, set),
  setPromptMode: (promptMode) => setPromptModeImpl(promptMode, set),
  setPrompt: (prompt) => setPromptImpl(prompt, set),
  setNegativePrompt: (value) => setNegativePromptImpl(value, set),
  setNaiOption: (key, value) => setNaiOptionImpl(key, value, set, get),
  resetNaiOptions: () => resetNaiOptionsImpl(set),
  insertPromptToComposer: (prompt) => insertPromptToComposerImpl(prompt, set),
  removeInsertedPromptFromComposer: (id) => removeInsertedPromptFromComposerImpl(id, set),
  moveInsertedPromptInComposer: (id, direction) => moveInsertedPromptInComposerImpl(id, direction, set),
  clearInsertedPrompts: () => clearInsertedPromptsImpl(set),

  selectHistory: (item) => selectHistoryImpl(item, set, get),
showHistorySequence: (sequenceId) => showHistorySequenceImpl(sequenceId, set, get),
markGeneratedResultsSeen: () => set({ unseenGeneratedCount: 0 }),

  selectHistoryShortcutTarget: (action) => selectHistoryShortcutTargetImpl(action, set, get),
trashHistoryItem: async (item) => trashHistoryItemImpl(item, set, get),
trashHistorySequence: async (sequenceId) => trashHistorySequenceImpl(sequenceId, set, get),
restorePendingTrash: async () => restorePendingTrashImpl(set, get),
clearPendingTrash: () => set({ trashPending: null }),

  permanentlyDeleteHistoryItemByClick: async (item) => {
    await get().permanentlyDeleteHistoryItemByShortcut(item);
  },

  permanentlyDeleteHistoryItemByShortcut: async (item) => permanentlyDeleteHistoryItemImpl(item, set, get),
removeFromHistory: (filename) => removeFromHistoryImpl(filename, set, get),
addHistoryItem: (item) => addHistoryItemImpl(item, set, get),
importLocalImageToHistory: async (file) => importLocalImageToHistoryImpl(file, set, get),

  getResolvedSize: () => getResolvedSizeImpl(get),

  generate: () => generateImpl(set, get),

  async generateMultimode(sizeOverride) {
    await generateMultimodeImpl(sizeOverride, set, get);
  },

  cancelMultimode: () => cancelMultimodeImpl(set, get),

  async runGenerate(sizeOverride) {
    await runGenerateImpl(sizeOverride, set, get);
  },

  confirmCustomSizeAdjustment: () => confirmCustomSizeAdjustmentImpl(set, get),

  cancelCustomSizeAdjustment: () => set({ customSizeConfirm: null }),

  hydrateHistory() {
    hydrateHistoryImpl(set, get);
  },

  showToast: (message, error = false) => showToastImpl(message, error, set),
  dismissToast: (id) => dismissToastImpl(id, set),
  showErrorCard: (code, params) => showErrorCardImpl(code, params, set),
  dismissErrorCard: (id) => dismissErrorCardImpl(id, set),

  // ── Workspace Profile actions ──
  setWorkspaceProfile(profile) {
    set({ workspaceProfile: profile });
    try { localStorage.setItem("imggen2.workspaceProfile", profile); } catch { /* non-critical */ }
  },
  togglePromptBuilder() {
    set((s) => ({ promptBuilderOpen: !s.promptBuilderOpen }));
  },
  toggleStoryboard() {
    set((s) => ({ storyboardActive: !s.storyboardActive }));
  },

  // ── Prompt Library actions (0.23) ──
  setPromptLibraryOpen(open) {
    set({ promptLibraryOpen: open });
  },
  togglePromptLibrary() {
    set((s) => ({ promptLibraryOpen: !s.promptLibraryOpen }));
  },

  loadPromptLibrary: () => loadPromptLibraryImpl(set),

  savePromptToLibrary: (payload) => savePromptToLibraryImpl(payload, set, get),

  deletePromptFromLibrary: (id) => deletePromptFromLibraryImpl(id, set, get),

  togglePromptFavorite: (id) => togglePromptFavoriteImpl(id, set, get),

  importPromptsToLibrary: (files) => importPromptsToLibraryImpl(files, set, get),

  toggleGalleryFavorite: (item) => toggleGalleryFavoriteImpl(item, set, get),

  // Canvas Mode actions (0.24)
  setCanvasZoom: (zoom) => set({ canvasZoom: Math.max(0.5, Math.min(3, zoom)) }),
  resetCanvasZoom: () => set({ canvasZoom: 1, canvasPanX: 0, canvasPanY: 0 }),
  setCanvasPan: (x, y) => setCanvasPanImpl(x, y, set),
  resetCanvasPan: () => set({ canvasPanX: 0, canvasPanY: 0 }),
  setCanvasExportBackground: (mode) => setCanvasExportBackgroundImpl(mode, set, get),
  setCanvasExportMatteColor: (color) => setCanvasExportMatteColorImpl(color, set, get),
}));

// While the user has not picked an effort, the panel's effort follows the lane it is on, so every request built from the panel
// (classic, form, canvas mode, graph run settings) carries that lane's default: none on the subscription lane, medium on the API-key lane.
useAppStore.subscribe((state, previous) => {
  if (state.reasoningEffortChosen || state.provider === previous.provider) return;
  const effort = defaultReasoningEffortFor(state.provider);
  if (state.reasoningEffort !== effort) useAppStore.setState({ reasoningEffort: effort });
});
