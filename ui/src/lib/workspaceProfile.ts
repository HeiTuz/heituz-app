export type WorkspaceProfile = "default" | "prompt-studio";

export type WorkspaceOverrides = {
  promptBuilderSurface: "off" | "right-panel" | "popup";
  composerPlacement: "sidebar" | "bottom";
  multimodeHistoryGrouping: "individual" | "sequence";
  restoreComposerFromHistory: boolean;
  viewerTools: "basic" | "zoom-pan";
};

/**
 * `restoreComposerFromHistory` is off in every preset: picking a result in the history never writes into the composer behind the
 * user's back (the text it would bring is the one the provider was sent, MPW's included). Taking a result's setup is a choice the
 * user makes with "restore settings", which shows what changes first. The flag stays, for a preset that wants the old behavior.
 */
export const DEFAULT_WORKSPACE_PRESET: WorkspaceOverrides = {
  promptBuilderSurface: "right-panel",
  composerPlacement: "sidebar",
  multimodeHistoryGrouping: "individual",
  restoreComposerFromHistory: false,
  viewerTools: "basic",
};

export const PROMPT_STUDIO_WORKSPACE_PRESET: WorkspaceOverrides = {
  promptBuilderSurface: "right-panel",
  composerPlacement: "bottom",
  multimodeHistoryGrouping: "sequence",
  restoreComposerFromHistory: false,
  viewerTools: "zoom-pan",
};

const PRESETS: Record<WorkspaceProfile, WorkspaceOverrides> = {
  default: DEFAULT_WORKSPACE_PRESET,
  "prompt-studio": PROMPT_STUDIO_WORKSPACE_PRESET,
};

export function resolveWorkspaceSettings(
  profile: WorkspaceProfile,
  overrides?: Partial<WorkspaceOverrides>,
): WorkspaceOverrides {
  const base = PRESETS[profile] ?? DEFAULT_WORKSPACE_PRESET;
  if (!overrides) return base;
  return { ...base, ...overrides };
}

export function isPromptBuilderEnabled(
  profile: WorkspaceProfile,
  overrides?: Partial<WorkspaceOverrides>,
): boolean {
  const resolved = resolveWorkspaceSettings(profile, overrides);
  return resolved.promptBuilderSurface !== "off";
}

export const WORKSPACE_PROFILE_STORAGE_KEY = "imggen2.workspaceProfile";
export const WORKSPACE_OVERRIDES_STORAGE_KEY = "imggen2.workspaceOverrides";
