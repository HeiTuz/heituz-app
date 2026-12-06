import { readFile } from "node:fs/promises";
import { config, CONFIG_SOURCE_FILE } from "../../config.js";
import { updateConfigFileAtomic } from "../configFileStore.js";
import { logWarn } from "../logger.js";
import { activeMpwSource } from "./active.js";
import { resolveMpwAutoUpdateSetting, type MpwAutoUpdateSetting, type MpwAutoUpdateSource } from "./auto-update-setting.js";
import { bundledMpwSource, type MpwBundleSource } from "./bundle.js";
import { MPW_CHANNEL_KEYS, type MpwChannelKey } from "./channel.js";
import { EMPTY_MPW_STATE, readMpwState, updateMpwState, type MpwLastCheck, type MpwUpdateState } from "./update-state.js";
import { mpwStoreSound } from "./update-store.js";

/**
 * What the settings show about the MPW this server works with, and the two changes they can ask for.
 *
 * The release in use is the one fixed when the server started (`active.ts`); nothing here changes it. A release that
 * waits and the last check come from `state.json`, read only when this server started with updates on: a server that
 * started with them off reads nothing under `<configDir>/mpw`, here as at its start. The setting is read from the config
 * file each time, because it is what the next start decides by and it can differ from what this run started with.
 *
 * The check this run made itself is kept in memory beside the saved one: a channel file that has not changed (304) is
 * written nowhere, so the state alone would go on showing the last check that fetched something.
 */

export interface MpwBundleStatus {
  /** The release this process works with, and whether it is the one the app ships or a downloaded one. */
  readonly active: { readonly version: string; readonly origin: "bundled" | "updated" };
  readonly bundled: { readonly version: string };
  /** A downloaded release the next start will take. */
  readonly pending: { readonly version: string } | null;
  /** The saved state names a downloaded release, in use or waiting: what going back would drop. */
  readonly downloaded: boolean;
  /**
   * The release the next start is expected to work with, by the setting and the state as they are now; that start checks
   * the release again and may still fall back. Null when this server cannot tell: it started with updates off and so
   * has not read the state a start with them on decides by.
   */
  readonly next: { readonly version: string; readonly origin: "bundled" | "updated" } | null;
  /** Null for a server that started with updates off as well: it checks nothing and reads no saved check. */
  readonly lastCheck: MpwCheckNote | null;
  /** `running`: this server started with updates on. `setting`: what the next start reads. `source: "env"` cannot be changed here. */
  readonly autoUpdate: { readonly running: boolean; readonly setting: boolean; readonly source: MpwAutoUpdateSource };
  /** False while this build trusts no release key: nothing is asked for or accepted, whatever the setting says. */
  readonly keysReady: boolean;
}

/** When a check ended and how (`MpwUpdateCheck.outcome`). */
export interface MpwCheckNote { readonly at: string; readonly outcome: string }

/** What the server started with: the same switch and folder its start decision and its updater were handed. */
export interface MpwStartupRecord { readonly enabled: boolean; readonly configDir: string }

const NOT_STARTED: MpwStartupRecord = Object.freeze({ enabled: false, configDir: "" });
let started: MpwStartupRecord = NOT_STARTED;
let checked: MpwCheckNote | null = null;

export function recordMpwStartup(options: MpwStartupRecord): void {
  started = Object.freeze({ enabled: options.enabled, configDir: options.configDir });
}

/** What the updater of this process hands over when its check ends (`MpwUpdaterOptions.onCheck`). */
export function recordMpwCheck(check: MpwCheckNote): void {
  checked = Object.freeze({ at: check.at, outcome: check.outcome });
}

export function resetMpwStartupRecordForTests(): void {
  started = NOT_STARTED;
  checked = null;
}

export class MpwSettingLockedError extends Error {
  constructor() { super("mpw.autoUpdate is fixed by IMGGEN2_MPW_AUTO_UPDATE"); }
}

export interface MpwSettingStore {
  /** `mpw.autoUpdate` as the next start will read it. Never rejects. */
  read(): Promise<MpwAutoUpdateSetting>;
  /** Saves it to the config file. Rejects with `MpwSettingLockedError` when the environment fixes the value. */
  write(enabled: boolean): Promise<void>;
}

export interface MpwSettingStoreInput {
  /** The file a change is saved to. */
  readonly configFile: string;
  /** The file the config was loaded from, read while `configFile` does not exist yet. */
  readonly loadedFrom?: string | null | undefined;
  /** Where the value this process loaded came from, and that value: an environment value stays what it is. */
  readonly loaded: MpwAutoUpdateSetting;
  readonly defaultValue: boolean;
}

const plain = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

async function savedAutoUpdate(files: readonly string[]): Promise<unknown> {
  for (const file of files) {
    try {
      const parsed: unknown = JSON.parse(await readFile(file, "utf8"));
      const mpw = plain(parsed) ? parsed.mpw : undefined;
      return plain(mpw) ? mpw.autoUpdate : undefined;
    } catch { /* absent or unreadable: the next file, then the default, as the config loader does */ }
  }
  return undefined;
}

export function createMpwSettingStore(input: MpwSettingStoreInput): MpwSettingStore {
  const files = [input.configFile, ...(input.loadedFrom && input.loadedFrom !== input.configFile ? [input.loadedFrom] : [])];
  return {
    async read() {
      if (input.loaded.source === "env") return input.loaded;
      return resolveMpwAutoUpdateSetting({ fileValue: await savedAutoUpdate(files), defaultValue: input.defaultValue });
    },
    async write(enabled) {
      if (input.loaded.source === "env") throw new MpwSettingLockedError();
      await updateConfigFileAtomic(input.configFile, (existing) => {
        existing.mpw = { ...(plain(existing.mpw) ? existing.mpw : {}), autoUpdate: enabled };
      });
    },
  };
}

/** The store over this process's own config. */
export function configMpwSettingStore(): MpwSettingStore {
  const { autoUpdate, autoUpdateSource, autoUpdateDefault } = config.mpw;
  return createMpwSettingStore({ configFile: config.storage.configFile, loadedFrom: CONFIG_SOURCE_FILE,
    loaded: { value: autoUpdate, source: autoUpdateSource }, defaultValue: autoUpdateDefault });
}

export interface MpwBundleStatusDeps {
  readonly started?: MpwStartupRecord | undefined;
  /** The check this run made itself, if any. */
  readonly checked?: MpwCheckNote | null | undefined;
  readonly active?: MpwBundleSource | undefined;
  readonly bundled?: MpwBundleSource | undefined;
  readonly keys?: readonly MpwChannelKey[] | undefined;
  readonly setting?: MpwSettingStore | undefined;
}

/** The saved update state of a server that started with updates on; the empty one otherwise, without a read. */
async function savedState(record: MpwStartupRecord): Promise<MpwUpdateState> {
  if (!record.enabled || !record.configDir) return EMPTY_MPW_STATE;
  // Nothing is read through a link, as at the start.
  if (!(await mpwStoreSound(record.configDir))) return EMPTY_MPW_STATE;
  return readMpwState(record.configDir);
}

/** The later of the saved check and this run's own. One that ended on an unchanged channel file is only ever this run's. */
function latestCheck(saved: MpwLastCheck | null, own: MpwCheckNote | null): MpwCheckNote | null {
  const latest = saved && own ? (Date.parse(own.at) >= Date.parse(saved.at) ? own : saved) : own ?? saved;
  return latest ? { at: latest.at, outcome: latest.outcome } : null;
}

function nextStart(record: MpwStartupRecord, setting: MpwAutoUpdateSetting, state: MpwUpdateState, bundled: MpwBundleSource): MpwBundleStatus["next"] {
  const shipped = { version: bundled.pin.version, origin: "bundled" as const };
  // A start with updates off reads no state and works with the shipped payload.
  if (!setting.value) return shipped;
  if (!record.enabled) return null;
  // As `startup.ts` takes them: the waiting release first, then the one that was active.
  const pin = state.pending ?? state.active;
  return pin ? { version: pin.version, origin: "updated" } : shipped;
}

export async function readMpwBundleStatus(deps: MpwBundleStatusDeps = {}): Promise<MpwBundleStatus> {
  const record = deps.started ?? started;
  const active = deps.active ?? activeMpwSource(), bundled = deps.bundled ?? bundledMpwSource();
  const state = await savedState(record);
  const setting = await (deps.setting ?? configMpwSettingStore()).read();
  const own = deps.checked === undefined ? checked : deps.checked;
  return {
    // The shipped payload is handed on as the very source the app ships, so its folder tells the two apart.
    active: { version: active.pin.version, origin: active.root === bundled.root ? "bundled" : "updated" },
    bundled: { version: bundled.pin.version },
    pending: state.pending ? { version: state.pending.version } : null,
    downloaded: Boolean(state.active || state.pending),
    next: nextStart(record, setting, state, bundled),
    lastCheck: record.enabled ? latestCheck(state.lastCheck, own) : null,
    autoUpdate: { running: record.enabled, setting: setting.value, source: setting.source },
    keysReady: (deps.keys ?? MPW_CHANNEL_KEYS).length > 0,
  };
}

export async function setMpwAutoUpdate(enabled: boolean, deps: MpwBundleStatusDeps = {}): Promise<void> {
  await (deps.setting ?? configMpwSettingStore()).write(enabled);
}

const holdsRelease = (state: MpwUpdateState): boolean => Boolean(state.active || state.previous || state.pending || state.etag);

/**
 * Back to the payload the app ships, from the next start: updates are switched off (a start with them off reads no
 * state and works with the shipped payload) and the downloaded releases are dropped from the state, so switching updates
 * on again later starts from the channel and not from what was held. The ETag goes with them, or that later check would
 * be told nothing changed. `floor` stays: this install still takes nothing below what it has held.
 *
 * The folders are left alone: this process may be working with one of them, and a start with updates on collects what
 * the state no longer names. A server that started with updates off touches nothing under `mpw/`, here as elsewhere.
 * Answers whether the state was cleared; the setting is saved first, so a state that could not be cleared still leaves
 * the next start on the shipped payload.
 */
export async function revertToBundledMpw(deps: MpwBundleStatusDeps = {}): Promise<{ readonly discarded: boolean }> {
  const record = deps.started ?? started;
  await setMpwAutoUpdate(false, deps);
  if (!record.enabled || !record.configDir) return { discarded: false };
  try {
    if (!(await mpwStoreSound(record.configDir))) return { discarded: false };
    let discarded = false;
    await updateMpwState(record.configDir, (state) => {
      discarded = holdsRelease(state);
      return discarded ? { ...state, active: null, previous: null, pending: null, etag: null } : state;
    });
    return { discarded };
  } catch {
    logWarn("mpw", "update.revert_state_unchanged", {});
    return { discarded: false };
  }
}
