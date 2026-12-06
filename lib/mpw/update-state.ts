import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { atomicWriteJson } from "../atomicWrite.js";
import { isMpwReleaseVersion, type MpwBundlePin } from "./bundle.js";

/**
 * What this install knows about downloaded MPW releases, in `<configDir>/mpw/state.json`:
 *
 *   active     the downloaded release in use (none: the app works with the one it ships)
 *   previous   the one that was active before it
 *   pending    a downloaded release waiting for the next server start
 *   lastCheck  when the channel was last asked and how that went
 *   etag       the channel file's ETag, sent back as If-None-Match
 *   floor      the highest version this install has held as a checked release; nothing below it is taken again
 *
 * The file is a note, not evidence: a release it names still has to carry a signed channel file and verify against it
 * every time the server starts (`startup.ts`). A file that is read and is not this shape counts as no state at all; a
 * file that is there but cannot be read is not that (`loadMpwState`), and nothing is decided or saved from it.
 * It is replaced by rename, so a reader sees the old file or the new one; there is no lock (the directory names are
 * derived from content, and a lost update only means a release is fetched again).
 */

export interface MpwLastCheck {
  /** ISO 8601 time of the check. */
  readonly at: string;
  /** A short machine word: what the check ended with. */
  readonly outcome: string;
  readonly detail?: string | undefined;
}

export interface MpwUpdateState {
  readonly active: MpwBundlePin | null;
  readonly previous: MpwBundlePin | null;
  readonly pending: MpwBundlePin | null;
  readonly lastCheck: MpwLastCheck | null;
  readonly etag: string | null;
  readonly floor: string | null;
}

export const EMPTY_MPW_STATE: MpwUpdateState = Object.freeze({ active: null, previous: null, pending: null, lastCheck: null, etag: null, floor: null });

const SHA256 = /^[0-9a-f]{64}$/;
const STATE_FIELDS = ["active", "etag", "floor", "lastCheck", "pending", "previous"];
// An entity tag as a server sends it. It goes back out in a request header, so nothing outside that form is kept.
const ETAG = /^(?:W\/)?"[\x21\x23-\x7e]{0,200}"$/;
const OUTCOME = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const MAX_STATE_BYTES = 64 << 10;

export const mpwUpdateDir = (configDir: string): string => join(configDir, "mpw");
export const mpwStatePath = (configDir: string): string => join(mpwUpdateDir(configDir), "state.json");
export const mpwVersionsDir = (configDir: string): string => join(mpwUpdateDir(configDir), "versions");
/** `<version>-<first 12 of the manifest sha256>`: derived from content, so two writers of one release agree on it. */
export const mpwVersionDirName = (pin: MpwBundlePin): string => `${pin.version}-${pin.manifestSha256.slice(0, 12)}`;
/** Where a downloaded release lives: `channel.json`, `manifest.json` and `plugin/`. */
export const mpwVersionRoot = (configDir: string, pin: MpwBundlePin): string => join(mpwVersionsDir(configDir), mpwVersionDirName(pin));

const plain = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function hasExactly(value: Record<string, unknown>, fields: readonly string[]): boolean {
  const keys = Object.keys(value).sort();
  return keys.length === fields.length && keys.every((key, index) => key === fields[index]);
}

/** The ETag of a response when it is one this state can hold, else `null`. */
export function normalizeMpwEtag(value: unknown): string | null {
  return typeof value === "string" && ETAG.test(value) ? value : null;
}

function parsePin(value: unknown): MpwBundlePin | null | undefined {
  if (value === null) return null;
  if (!plain(value) || !hasExactly(value, ["manifestSha256", "version"])) return undefined;
  const { version, manifestSha256 } = value;
  if (!isMpwReleaseVersion(version) || typeof manifestSha256 !== "string" || !SHA256.test(manifestSha256)) return undefined;
  return { version, manifestSha256 };
}

function parseLastCheck(value: unknown): MpwLastCheck | null | undefined {
  if (value === null) return null;
  if (!plain(value)) return undefined;
  const { at, outcome, detail, ...rest } = value;
  if (Object.keys(rest).length > 0) return undefined;
  if (typeof at !== "string" || at.length > 40 || Number.isNaN(Date.parse(at))) return undefined;
  if (typeof outcome !== "string" || !OUTCOME.test(outcome)) return undefined;
  if (detail !== undefined && (typeof detail !== "string" || detail.length > 300)) return undefined;
  return typeof detail === "string" ? { at, outcome, detail } : { at, outcome };
}

/** The state a text stands for, or `null` when it is not exactly this shape. */
export function parseMpwState(text: string): MpwUpdateState | null {
  let value: unknown;
  try { value = JSON.parse(text); } catch { return null; }
  if (!plain(value) || !hasExactly(value, STATE_FIELDS)) return null;
  const active = parsePin(value.active), previous = parsePin(value.previous), pending = parsePin(value.pending);
  const lastCheck = parseLastCheck(value.lastCheck);
  if (active === undefined || previous === undefined || pending === undefined || lastCheck === undefined) return null;
  if (value.etag !== null && normalizeMpwEtag(value.etag) === null) return null;
  if (value.floor !== null && !isMpwReleaseVersion(value.floor)) return null;
  return { active, previous, pending, lastCheck, etag: value.etag as string | null, floor: value.floor as string | null };
}

export interface MpwStateRead {
  readonly state: MpwUpdateState;
  /** False when a file is there and could not be read: `state` is then empty for want of knowing, not because nothing is saved. */
  readonly known: boolean;
}

/**
 * The saved state, and whether it is known. No file, an oversized one and one of another shape are the empty state,
 * known. Any other failure to read (no permission, a folder in its place, a disk error) leaves it unknown: a caller that
 * went on from there would collect or forget releases the real file still names. Never throws.
 */
export async function loadMpwState(configDir: string): Promise<MpwStateRead> {
  let bytes: Buffer;
  try {
    bytes = await readFile(mpwStatePath(configDir));
  } catch (error) {
    return { state: EMPTY_MPW_STATE, known: (error as NodeJS.ErrnoException).code === "ENOENT" };
  }
  if (bytes.length > MAX_STATE_BYTES) return { state: EMPTY_MPW_STATE, known: true };
  return { state: parseMpwState(bytes.toString("utf8")) ?? EMPTY_MPW_STATE, known: true };
}

/** The saved state, or the empty one when there is none or it cannot be read. For a reader that only looks; this never throws. */
export async function readMpwState(configDir: string): Promise<MpwUpdateState> {
  return (await loadMpwState(configDir)).state;
}

/** Replaces the saved state. Throws when the state is not one `parseMpwState` would read back, or the disk refuses. */
export async function writeMpwState(configDir: string, state: MpwUpdateState): Promise<void> {
  const { active, previous, pending, lastCheck, etag, floor } = state;
  const data = { active, previous, pending, lastCheck, etag, floor };
  if (!parseMpwState(JSON.stringify(data))) throw new TypeError("not a valid MPW update state");
  await mkdir(mpwUpdateDir(configDir), { recursive: true, mode: 0o700 });
  await atomicWriteJson(mpwStatePath(configDir), data);
}

const queues = new Map<string, Promise<unknown>>();

/**
 * Reads the state, applies `change` and writes the result, one change at a time per folder within this process, so two
 * callers do not undo each other. Returning the state it was given writes nothing. Rejects when the write fails, and
 * when the saved state cannot be read: a change built on an unread state would overwrite what the file names.
 */
export function updateMpwState(configDir: string, change: (state: MpwUpdateState) => MpwUpdateState): Promise<MpwUpdateState> {
  const key = mpwStatePath(configDir);
  const run = (queues.get(key) ?? Promise.resolve()).then(async () => {
    const read = await loadMpwState(configDir);
    if (!read.known) throw new Error("the saved MPW update state cannot be read");
    const current = read.state;
    const next = change(current);
    if (next !== current) await writeMpwState(configDir, next);
    return next;
  });
  const tail = run.then(() => undefined, () => undefined);
  queues.set(key, tail);
  void tail.then(() => { if (queues.get(key) === tail) queues.delete(key); });
  return run;
}
