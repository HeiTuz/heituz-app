export const PERSISTED_KEYS = [
  // layout
  "imggen2.rightPanelOpen",
  "imggen2.uiMode",
  "imggen2.historyStripLayout",
  // canvas
  "imggen2.canvas.exportBackground.v1",
  // generation singletons
  "imggen2.imageModel",
  "imggen2.reasoningEffort",
  "imggen2.webSearchEnabled",
  // generation defaults blob (provider/quality/size/format/moderation/count/...)
  "imggen2.generationDefaults",
  // runtime
  "imggen2.inFlight",
  "imggen2.selectedFilename",
  "imggen2.activeSessionId",
  "imggen2.graphTabId",
  // gallery (added in #42)
  "imggen2.galleryScope",
  "imggen2.galleryDefaultScope",
  // i18n
  "imggen2.locale",
  // workspace
  "imggen2.workspaceProfile",
  "imggen2.workspaceOverrides",
  // video
  "imggen2.videoDefaults",
  // agent
  // retired 2607: agent pane preference — rail is the only desktop mode; key kept as historical registry member
  "imggen2.agentPanePreference",
  // nai — APPEND ONLY: the constants below index into this array, so inserting
  // anywhere but the end silently repoints an existing exported key.
  "imggen2.naiOptions",
  "imggen2.coreSelectionMemory.v1",
  // onboarding: first-run welcome skipped or a provider chosen
  "imggen2.onboardingDismissed",
  "imggen2.workSettingsSeen.v1",
  "imggen2.canvas.connection.v1",
  // library screen: the tab it was left on (results | assets)
  "imggen2.libraryTab",
  // retired 2610: how a tab showed its list (viewer | grid); the library now always opens on the grid. Kept as a historical
  // registry member, and storePersistence.retireLibraryView() removes the stored value at launch.
  "imggen2.libraryView",
  // styles screen: the default "my photo" and the last style picked on this device
  "imggen2.stylesStudio",
  // home: the HeiTuz sign-in line in the account card was closed on this device
  "imggen2.signInNudgeDismissed.v1",
  // generation: the saved effort is a pick made under the lane defaults, not the old shared medium (storePersistence.migrateSavedReasoningEffort)
  "imggen2.reasoningEffortLaneDefaults.v1",
  // astryx overhaul (indices 29-31, appended once; later work imports the constants and adds no key of its own)
  // edit session: the filename of the result the editor was last left on, which the rail's edit entry restores
  "imggen2.editSession.lastFilename.v1",
  // shell notice: the credit grant period whose low-balance notice was closed on this device
  "imggen2.notice.lowBalanceDismissed.v1",
  // toast: the first-result toast has been shown once on this device
  "imggen2.toast.firstResultShown.v1",
  // generation: the saved subscription-lane Terra pick was moved to the new default once (coreSelectionPersistence.migrateSavedOauthDefaultModel)
  "imggen2.oauthDefaultModelMigrated.v1",
] as const;

export type PersistedKey = (typeof PERSISTED_KEYS)[number];

export const RIGHT_PANEL_OPEN_STORAGE_KEY = PERSISTED_KEYS[0];
export const UI_MODE_STORAGE_KEY = PERSISTED_KEYS[1];
export const HISTORY_STRIP_LAYOUT_STORAGE_KEY = PERSISTED_KEYS[2];
export const CANVAS_EXPORT_BG_KEY = PERSISTED_KEYS[3];
export const IMAGE_MODEL_STORAGE_KEY = PERSISTED_KEYS[4];
export const REASONING_EFFORT_STORAGE_KEY = PERSISTED_KEYS[5];
export const WEB_SEARCH_STORAGE_KEY = PERSISTED_KEYS[6];
export const GENERATION_DEFAULTS_STORAGE_KEY = PERSISTED_KEYS[7];
export const IN_FLIGHT_STORAGE_KEY = PERSISTED_KEYS[8];
export const SELECTED_FILENAME_STORAGE_KEY = PERSISTED_KEYS[9];
export const ACTIVE_SESSION_ID_STORAGE_KEY = PERSISTED_KEYS[10];
export const GRAPH_TAB_ID_KEY = PERSISTED_KEYS[11];
export const GALLERY_SCOPE_STORAGE_KEY = PERSISTED_KEYS[12];
export const GALLERY_DEFAULT_SCOPE_STORAGE_KEY = PERSISTED_KEYS[13];
export const WORKSPACE_PROFILE_STORAGE_KEY = PERSISTED_KEYS[15];
export const WORKSPACE_OVERRIDES_STORAGE_KEY = PERSISTED_KEYS[16];
export const VIDEO_DEFAULTS_STORAGE_KEY = PERSISTED_KEYS[17];
export const NAI_OPTIONS_STORAGE_KEY = PERSISTED_KEYS[19];
export const CORE_SELECTION_MEMORY_STORAGE_KEY = PERSISTED_KEYS[20];
export const ONBOARDING_DISMISSED_STORAGE_KEY = PERSISTED_KEYS[21];
export const WORK_SETTINGS_SEEN_STORAGE_KEY = PERSISTED_KEYS[22];

export const CANVAS_CONNECTION_KEY = PERSISTED_KEYS[23];
export const LIBRARY_TAB_STORAGE_KEY = PERSISTED_KEYS[24];
export const LIBRARY_VIEW_STORAGE_KEY = PERSISTED_KEYS[25];
export const STYLES_STUDIO_STORAGE_KEY = PERSISTED_KEYS[26];
export const SIGN_IN_NUDGE_DISMISSED_STORAGE_KEY = PERSISTED_KEYS[27];
export const REASONING_LANE_DEFAULTS_MIGRATED_KEY = PERSISTED_KEYS[28];
export const EDIT_LAST_FILENAME_STORAGE_KEY = PERSISTED_KEYS[29];
export const LOW_BALANCE_NOTICE_DISMISSED_STORAGE_KEY = PERSISTED_KEYS[30];
export const FIRST_RESULT_TOAST_SHOWN_STORAGE_KEY = PERSISTED_KEYS[31];
export const OAUTH_DEFAULT_MODEL_MIGRATED_KEY = PERSISTED_KEYS[32];

export const PERSISTED_REGISTRY: Record<
  PersistedKey,
  {
    domain: "layout" | "canvas" | "generation" | "runtime" | "gallery" | "i18n";
    shape: string;
    resetSafe: boolean;
  }
> = {
  "imggen2.rightPanelOpen": { domain: "layout", shape: "json:boolean", resetSafe: true },
  "imggen2.uiMode": { domain: "layout", shape: "string", resetSafe: true },
  "imggen2.historyStripLayout": { domain: "layout", shape: "string", resetSafe: true },
  "imggen2.agentPanePreference": { domain: "layout", shape: "string:expanded|rail", resetSafe: true },
  "imggen2.canvas.exportBackground.v1": { domain: "canvas", shape: "json:{mode,matteColor}", resetSafe: true },
  "imggen2.imageModel": { domain: "generation", shape: "string", resetSafe: true },
  "imggen2.reasoningEffort": { domain: "generation", shape: "string", resetSafe: true },
  "imggen2.webSearchEnabled": { domain: "generation", shape: "string:boolean", resetSafe: true },
  "imggen2.generationDefaults": { domain: "generation", shape: "json:GenerationDefaults", resetSafe: true },
  "imggen2.inFlight": { domain: "runtime", shape: "json:array", resetSafe: true },
  "imggen2.selectedFilename": { domain: "runtime", shape: "string", resetSafe: true },
  "imggen2.activeSessionId": { domain: "runtime", shape: "string", resetSafe: true },
  "imggen2.graphTabId": { domain: "runtime", shape: "session:string", resetSafe: true },
  "imggen2.galleryScope": { domain: "gallery", shape: "string", resetSafe: true },
  "imggen2.galleryDefaultScope": { domain: "gallery", shape: "string", resetSafe: true },
  "imggen2.locale": { domain: "i18n", shape: "string", resetSafe: true },
  "imggen2.workspaceProfile": { domain: "layout", shape: "string", resetSafe: true },
  "imggen2.workspaceOverrides": { domain: "layout", shape: "json:WorkspaceOverrides", resetSafe: true },
  "imggen2.videoDefaults": { domain: "generation", shape: "json:{model,duration,resolution,aspectRatio}", resetSafe: true },
  // Sparse: only the fields the user changed. An absent field keeps following
  // the operator's configuration instead of a compiled-in constant.
  "imggen2.naiOptions": { domain: "generation", shape: "json:NaiOptionOverrides", resetSafe: true },
  "imggen2.coreSelectionMemory.v1": { domain: "generation", shape: "json:{version:1,lanes:CoreSelectionMemory}", resetSafe: true },
  "imggen2.onboardingDismissed": { domain: "layout", shape: "string:1", resetSafe: true },
  "imggen2.canvas.connection.v1": { domain: "canvas", shape: "json:receipt-map", resetSafe: false },
  "imggen2.workSettingsSeen.v1": { domain: "layout", shape: "string:1", resetSafe: true },
  "imggen2.libraryTab": { domain: "layout", shape: "string:results|assets|trash", resetSafe: true },
  "imggen2.libraryView": { domain: "layout", shape: "string:viewer|grid", resetSafe: true },
  "imggen2.stylesStudio": { domain: "layout", shape: "json:{defaultPhotoId,styleId}", resetSafe: true },
  "imggen2.signInNudgeDismissed.v1": { domain: "layout", shape: "string:1", resetSafe: true },
  "imggen2.reasoningEffortLaneDefaults.v1": { domain: "generation", shape: "string:1", resetSafe: true },
  "imggen2.editSession.lastFilename.v1": { domain: "runtime", shape: "string", resetSafe: true },
  "imggen2.notice.lowBalanceDismissed.v1": { domain: "layout", shape: "string:grantPeriodId", resetSafe: true },
  "imggen2.toast.firstResultShown.v1": { domain: "layout", shape: "string:1", resetSafe: true },
  "imggen2.oauthDefaultModelMigrated.v1": { domain: "generation", shape: "string:1", resetSafe: true },
};
