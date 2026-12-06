import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { logEvent, logWarn } from "../logger.js";
import { bundledMpwSource, type MpwBundlePin, type MpwBundleSource } from "./bundle.js";
import { checkMpwVersionRule, compareMpwVersions, MPW_CHANNEL_KEYS, MPW_CHANNEL_MAX_BYTES, verifyMpwChannel, type MpwChannelKey } from "./channel.js";
import { checkMpwBundleCompat } from "./compat.js";
import { loadMpwState, writeMpwState, type MpwUpdateState } from "./update-state.js";
import { collectMpwGarbage, locateMpwVersion, mpwStoreSound } from "./update-store.js";

/**
 * Which MPW a server works with, decided once when it starts and handed to `freezeActiveMpwSource`.
 *
 * A downloaded release is used only when all of this holds again at this start: its folder and every folder above it
 * under the config folder is a directory itself (no link), its channel file is signed by a key this build trusts and
 * names exactly that release, it is newer than the payload the app ships, not below the highest release this install
 * has held and of the shipped major and loader contract, and the files pass the bundle, path and loader checks. The
 * source handed back names the release by its real path. A release waiting from an earlier run is tried first
 * and becomes the active one; when it fails, the release that was active is tried; when that fails too, or there is
 * none, the server works with the payload it ships. A release that fails is dropped from the state, and the saved ETag
 * with it, so the next check fetches it again instead of being told nothing changed.
 *
 * When the state file is there but cannot be read, or `mpw/` or `versions/` is a link, the answer is the shipped payload
 * and the folder is left exactly as it is: collecting on a state nobody read would remove releases it still names.
 *
 * With updates off nothing under the config folder is read: the answer is the shipped payload, as before updates existed.
 */

export interface MpwStartupOptions {
  /** `mpw.autoUpdate`. Off: the state folder is not touched. */
  readonly enabled: boolean;
  readonly configDir: string;
  readonly keys?: readonly MpwChannelKey[] | undefined;
  /** The payload the app ships. Tests hand in a fixture. */
  readonly bundled?: MpwBundleSource | undefined;
  /** The clock leftovers are aged by. */
  readonly now?: (() => number) | undefined;
}

export interface MpwDroppedRelease {
  readonly slot: "pending" | "active";
  readonly version: string;
  readonly reason: string;
}

export interface MpwStartupResolution {
  readonly source: MpwBundleSource;
  readonly origin: "bundled" | "updated";
  /** A waiting release became the active one at this start. */
  readonly promoted: boolean;
  readonly dropped: readonly MpwDroppedRelease[];
}

type Evaluation = { readonly ok: true; readonly source: MpwBundleSource } | { readonly ok: false; readonly reason: string };

interface Context { readonly configDir: string; readonly keys: readonly MpwChannelKey[]; readonly bundled: MpwBundleSource; readonly floor: string | null }

async function readChannelFile(root: string): Promise<string | undefined> {
  try {
    const path = join(root, "channel.json");
    const info = await lstat(path);
    if (!info.isFile() || info.size > MPW_CHANNEL_MAX_BYTES) return undefined;
    return await readFile(path, "utf8");
  } catch { return undefined; }
}

/** Everything a downloaded release must pass again before this process works with it. */
async function evaluate(pin: MpwBundlePin, context: Context): Promise<Evaluation> {
  const located = await locateMpwVersion(context.configDir, pin);
  if (located.ok === false) return { ok: false, reason: `folder-${located.reason}` };
  const { root } = located;
  const text = await readChannelFile(root);
  if (text === undefined) return { ok: false, reason: "channel-unreadable" };
  const verified = verifyMpwChannel(text, context.keys);
  if (verified.ok === false) return { ok: false, reason: `channel-${verified.reason}` };
  const { pointer } = verified.channel;
  // The signed file must be the one for this release, not another validly signed one copied beside it.
  if (pointer.version !== pin.version || pointer.manifestSha256 !== pin.manifestSha256) return { ok: false, reason: "channel-mismatch" };
  const rule = checkMpwVersionRule(pointer, context.bundled.pin, [], context.floor);
  // `current` here means the shipped payload is at this version already (whatever its hash), so it is used instead.
  if (rule.ok === false) return { ok: false, reason: rule.reason === "current" ? "same-version-as-shipped" : `version-${rule.reason}` };
  const compat = await checkMpwBundleCompat({ root, pin }, { claudeLane: false });
  if (compat.ok === false) return { ok: false, reason: `${compat.check}: ${compat.reason}` };
  return { ok: true, source: { root, pin } };
}

const newerThan = (pin: MpwBundlePin, other: MpwBundlePin): boolean => compareMpwVersions(pin.version, other.version) > 0;

interface Decision {
  readonly state: MpwUpdateState;
  readonly source: MpwBundleSource | undefined;
  readonly promoted: boolean;
  readonly dropped: MpwDroppedRelease[];
  /** The releases that failed: their folders are removed at once. */
  readonly failed: MpwBundlePin[];
}

async function decide(state: MpwUpdateState, context: Context): Promise<Decision> {
  let { active, previous, pending, etag, floor } = state;
  let source: MpwBundleSource | undefined;
  let promoted = false;
  const dropped: MpwDroppedRelease[] = [], failed: MpwBundlePin[] = [];
  const drop = (slot: MpwDroppedRelease["slot"], pin: MpwBundlePin, reason: string) => { dropped.push({ slot, version: pin.version, reason }); failed.push(pin); etag = null; };
  if (pending) {
    const result: Evaluation = active && !newerThan(pending, active) ? { ok: false, reason: "not-newer-than-active" } : await evaluate(pending, context);
    if (result.ok === false) drop("pending", pending, result.reason);
    else { previous = active; active = pending; source = result.source; promoted = true; }
    pending = null;
  }
  if (!source && active) {
    const result = await evaluate(active, context);
    if (result.ok === false) { drop("active", active, result.reason); active = null; }
    else source = result.source;
  }
  // A release the shipped payload has caught up with is never used again: let it be collected.
  if (previous && !newerThan(previous, context.bundled.pin)) previous = null;
  // The release this start works with passed every check: the mark of how high this install has been follows it up.
  if (source && (floor === null || compareMpwVersions(source.pin.version, floor) > 0)) floor = source.pin.version;
  const changed = active !== state.active || previous !== state.previous || pending !== state.pending || etag !== state.etag || floor !== state.floor;
  return { state: changed ? { ...state, active, previous, pending, etag, floor } : state, source, promoted, dropped, failed };
}

/**
 * The MPW source to fix for this process. Never throws: whatever goes wrong, the answer is the shipped payload.
 */
export async function resolveStartupMpwSource(options: MpwStartupOptions): Promise<MpwStartupResolution> {
  const bundled = options.bundled ?? bundledMpwSource();
  const shipped: MpwStartupResolution = { source: bundled, origin: "bundled", promoted: false, dropped: [] };
  // An empty folder name would be read relative to the working directory: that is no config folder.
  if (!options.enabled || !options.configDir) return shipped;
  try {
    // Nothing is read, written or removed through a link, nor decided on a state file that is there but unread.
    if (!(await mpwStoreSound(options.configDir))) { logWarn("mpw", "update.folder_refused", {}); return shipped; }
    const { state, known } = await loadMpwState(options.configDir);
    if (!known) { logWarn("mpw", "update.state_unreadable", {}); return shipped; }
    const context: Context = { configDir: options.configDir, keys: options.keys ?? MPW_CHANNEL_KEYS, bundled, floor: state.floor };
    const decision = await decide(state, context);
    for (const entry of decision.dropped) logWarn("mpw", "update.dropped", { slot: entry.slot, version: entry.version, reason: entry.reason });
    if (decision.state !== state) {
      // Not saved: the same decision is simply made again at the next start.
      await writeMpwState(options.configDir, decision.state).catch(() => logWarn("mpw", "update.state_unwritable", {}));
    }
    await collectMpwGarbage(options.configDir, decision.state, (options.now ?? Date.now)(), decision.failed);
    if (!decision.source) return { ...shipped, dropped: decision.dropped };
    if (decision.promoted) logEvent("mpw", "update.promoted", { version: decision.source.pin.version });
    return { source: decision.source, origin: "updated", promoted: decision.promoted, dropped: decision.dropped };
  } catch {
    logWarn("mpw", "update.startup_failed", {});
    return shipped;
  }
}
