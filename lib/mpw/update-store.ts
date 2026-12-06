import { randomBytes } from "node:crypto";
import { lstat, mkdir, readdir, readFile, realpath, rename, rm, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { MPW_BUNDLE_LIMITS, MpwBundleError, verifyMpwBundle, type MpwBundlePin } from "./bundle.js";
import { MPW_CHANNEL_MAX_BYTES } from "./channel.js";
import { checkMpwPayloadEntries } from "./compat.js";
import { mpwUpdateDir, mpwVersionDirName, mpwVersionRoot, mpwVersionsDir, type MpwUpdateState } from "./update-state.js";

/**
 * The folders of downloaded MPW releases under `<configDir>/mpw`:
 *
 *   staging-<random>/            a release being written and checked; never read as a release
 *   versions/<ver>-<sha12>/      a release that passed its checks: channel.json, manifest.json, plugin/**
 *
 * A release reaches `versions/` by one rename of a finished staging folder, so a half-written release is never found
 * there. Leftovers of a run that stopped half-way (staging folders, temporary state files) are ignored by every reader
 * and removed at a later start once they are an hour old, which no running download is.
 *
 * The user can write here, so no link is trusted: `mpw/`, `versions/`, a release's folder and its `plugin/` must each be
 * a directory itself. Through a link the app would read, write or remove in whatever folder the link names.
 */

export const MPW_STAGING_PREFIX = "staging-";
export const MPW_LEFTOVER_MAX_AGE_MS = 60 * 60 * 1000;
const STATE_TEMP = /^state\.json\..+\.tmp$/;
// What `mpwVersionDirName` makes. Nothing else in `versions/` is this app's to remove.
const RELEASE_DIR = /^\d+\.\d+\.\d+-[0-9a-f]{12}$/;

/** `directory` for a directory itself, `absent` when nothing is there, `other` for anything else (a link, a file, no access). */
async function kindOf(path: string): Promise<"directory" | "absent" | "other"> {
  try {
    return (await lstat(path)).isDirectory() ? "directory" : "other";
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? "absent" : "other";
  }
}

/** Whether `<configDir>/mpw` and its `versions/` are each a directory itself or not there yet. When not, nothing is done in them. */
export async function mpwStoreSound(configDir: string): Promise<boolean> {
  for (const dir of [mpwUpdateDir(configDir), mpwVersionsDir(configDir)]) {
    if (await kindOf(dir) === "other") return false;
  }
  return true;
}

export type MpwVersionLocation = { readonly ok: true; readonly root: string } | { readonly ok: false; readonly reason: "absent" | "not-a-directory" };

/**
 * A downloaded release's folder by its real path: `<real config folder>/mpw/versions/<ver>-<sha12>`. Every step below the
 * config folder, down to the release's `plugin/`, must be a directory itself. Behind a link, the tree that is verified
 * and the tree a later reader opens (the Claude CLI is handed the plugin directory by path) could be two different ones.
 */
export async function locateMpwVersion(configDir: string, pin: MpwBundlePin): Promise<MpwVersionLocation> {
  let dir: string;
  try { dir = await realpath(configDir); } catch { return { ok: false, reason: "absent" }; }
  for (const part of ["mpw", "versions", mpwVersionDirName(pin), "plugin"]) {
    dir = join(dir, part);
    const kind = await kindOf(dir);
    if (kind !== "directory") return { ok: false, reason: kind === "absent" ? "absent" : "not-a-directory" };
  }
  return { ok: true, root: dirname(dir) };
}

export interface MpwStagedContent {
  /** The channel file exactly as it was verified; it is re-verified from disk at every start. */
  readonly channelText: string;
  /** `manifest.json` exactly as it was hashed. */
  readonly manifestText: string;
  /** Plugin files by their path inside `plugin/`. */
  readonly files: ReadonlyMap<string, Uint8Array>;
}

/** A new, empty staging folder. */
export async function createMpwStaging(configDir: string): Promise<string> {
  const dir = join(mpwUpdateDir(configDir), `${MPW_STAGING_PREFIX}${randomBytes(8).toString("hex")}`);
  await mkdir(mpwUpdateDir(configDir), { recursive: true, mode: 0o700 });
  await mkdir(dir, { mode: 0o700 });
  return dir;
}

/** Removes a staging folder. Never throws: a folder that stays is removed by a later start. */
export async function removeMpwStaging(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true }).catch(() => undefined);
}

/**
 * Writes a release into a staging folder. The path and size rules are asked first, so a payload that names a file outside
 * the plugin directory, or one the app does not read, is refused before anything is written. Throws MpwBundleError for a
 * refused payload and the file system's own error when the disk refuses.
 */
export async function writeMpwStagedBundle(staging: string, content: MpwStagedContent): Promise<void> {
  if (Buffer.byteLength(content.channelText, "utf8") > MPW_CHANNEL_MAX_BYTES) throw new MpwBundleError("channel file is larger than allowed");
  if (Buffer.byteLength(content.manifestText, "utf8") > MPW_BUNDLE_LIMITS.manifestBytes) throw new MpwBundleError("manifest is larger than allowed");
  const refused = checkMpwPayloadEntries([...content.files].map(([path, bytes]) => ({ path, bytes: bytes.length })));
  if (refused) throw new MpwBundleError(refused);
  // `wx` everywhere: nothing in a staging folder is ever written twice.
  await writeFile(join(staging, "channel.json"), content.channelText, { flag: "wx", mode: 0o600 });
  await writeFile(join(staging, "manifest.json"), content.manifestText, { flag: "wx", mode: 0o600 });
  for (const [path, bytes] of content.files) {
    const target = join(staging, "plugin", path);
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    await writeFile(target, bytes, { flag: "wx", mode: 0o600 });
  }
}

const occupied = (error: unknown): boolean => ["ENOTEMPTY", "EEXIST"].includes((error as NodeJS.ErrnoException).code ?? "");

/**
 * Moves a checked staging folder to `versions/<ver>-<sha12>` and returns that folder. When the release is already there
 * (another run fetched it) and still verifies, it is kept and only its channel file is replaced by this one; a damaged
 * one is put aside and replaced whole. Throws when the disk refuses; the staging folder is then the caller's to remove.
 */
export async function commitMpwStaging(configDir: string, staging: string, pin: MpwBundlePin): Promise<string> {
  const root = mpwVersionRoot(configDir, pin);
  await mkdir(mpwVersionsDir(configDir), { recursive: true, mode: 0o700 });
  try {
    await rename(staging, root);
    return root;
  } catch (error) {
    if (!occupied(error)) throw error;
  }
  const intact = await verifyMpwBundle({ root, pin }).then(() => true, () => false);
  if (intact) {
    await rename(join(staging, "channel.json"), join(root, "channel.json"));
    await removeMpwStaging(staging);
    return root;
  }
  // Named like a staging folder, so a start removes it if this run stops before it does.
  const aside = join(mpwUpdateDir(configDir), `${MPW_STAGING_PREFIX}${randomBytes(8).toString("hex")}`);
  await rename(root, aside);
  await rename(staging, root);
  await removeMpwStaging(aside);
  return root;
}

/**
 * Puts a newly verified channel file in the place of the one a release in `versions/` carries (the same release signed
 * again, as when a key is replaced). By rename, so a reader finds one file or the other. Does nothing when the release
 * is not there or already carries this text; throws when the disk refuses.
 */
export async function refreshMpwChannelFile(configDir: string, pin: MpwBundlePin, channelText: string): Promise<void> {
  const located = await locateMpwVersion(configDir, pin);
  if (located.ok === false) return;
  const target = join(located.root, "channel.json");
  if (await readFile(target, "utf8").catch(() => undefined) === channelText) return;
  // Written in a staging folder: a run that stops here leaves only what a later start removes.
  const staging = await createMpwStaging(configDir);
  try {
    await writeFile(join(staging, "channel.json"), channelText, { flag: "wx", mode: 0o600 });
    await rename(join(staging, "channel.json"), target);
  } finally {
    await removeMpwStaging(staging);
  }
}

async function olderThan(path: string, limitMs: number, now: number): Promise<boolean> {
  try { return now - (await lstat(path)).mtimeMs > limitMs; } catch { return false; }
}

async function names(dir: string): Promise<string[]> {
  try { return await readdir(dir); } catch { return []; }
}

/** Removes one entry of `versions/`: a folder with what it holds, anything else (a link, a file) by its own name only. */
async function removeEntry(path: string): Promise<void> {
  try {
    if ((await lstat(path)).isDirectory()) await rm(path, { recursive: true, force: true });
    else await unlink(path);
  } catch { /* stays for a later start */ }
}

/**
 * Removes what nothing refers to. In `versions/`, entries named like a release that are not the state's active, previous
 * or pending one: those in `discard` (they just failed their checks) at once, the others once they are an hour old. A
 * younger one may have been moved in by a check in another process that has yet to note it in the state. Beside it,
 * staging folders and temporary state files older than an hour. Anything else is left alone, and nothing is done when
 * `mpw/` or `versions/` is not a directory itself. Never throws.
 */
export async function collectMpwGarbage(configDir: string, state: MpwUpdateState, now: number = Date.now(), discard: readonly MpwBundlePin[] = []): Promise<void> {
  if (!(await mpwStoreSound(configDir))) return;
  const base = mpwUpdateDir(configDir), versions = mpwVersionsDir(configDir);
  const kept = new Set([state.active, state.previous, state.pending].flatMap((pin) => (pin ? [mpwVersionDirName(pin)] : [])));
  const failed = new Set(discard.map(mpwVersionDirName));
  for (const name of await names(versions)) {
    if (!RELEASE_DIR.test(name) || kept.has(name)) continue;
    if (failed.has(name) || await olderThan(join(versions, name), MPW_LEFTOVER_MAX_AGE_MS, now)) await removeEntry(join(versions, name));
  }
  for (const name of await names(base)) {
    const leftover = name.startsWith(MPW_STAGING_PREFIX) || STATE_TEMP.test(name);
    if (leftover && await olderThan(join(base, name), MPW_LEFTOVER_MAX_AGE_MS, now)) await rm(join(base, name), { recursive: true, force: true }).catch(() => undefined);
  }
}
