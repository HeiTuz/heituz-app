import { createHash } from "node:crypto";
import { lstat, readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { PINNED_MPW } from "./pinned.js";

/**
 * An MPW payload (a bundle), checked against the pin of its source before anything reads it. The one this app ships is
 * `resources/mpw`; which bundle a process works with is `active.ts`.
 *
 *   <root>/manifest.json   version, source commit, sha256 and size of every file
 *   <root>/plugin/**       the files (a plugin directory: skills/mpw/SKILL.md, references/, licences, manifests)
 *
 * Nothing is trusted by name. The manifest must hash to the value its source pins (for the shipped bundle the one in
 * code: `pinned.ts`, written by `scripts/sync-mpw.mjs`), the directory must hold exactly the files the manifest lists (no
 * extra file, no symlink, no special file), and each file must match its sha256 and size. Any difference fails closed: the
 * caller gets an error and no MPW step runs. A bundle that was edited, truncated or swapped never reaches a model.
 */

export const MPW_BUNDLE_SCHEMA = "imggen2.mpw-bundle/1";
const MAX_MANIFEST_BYTES = 1 << 20;
const MAX_FILES = 1000;
const MAX_TOTAL_BYTES = 16 << 20;
/** The size rules of a bundle, for a caller that must refuse one before it is written to disk (`compat.ts`). */
export const MPW_BUNDLE_LIMITS = { manifestBytes: MAX_MANIFEST_BYTES, files: MAX_FILES, totalBytes: MAX_TOTAL_BYTES } as const;
export const MPW_BUNDLE_REQUIRED_FILES = [".claude-plugin/plugin.json", ".codex-plugin/plugin.json", "LICENSE", "skills/mpw/SKILL.md", "skills/mpw/LICENSE"] as const;
const REQUIRED_FILES = MPW_BUNDLE_REQUIRED_FILES;
const SHA256 = /^[0-9a-f]{64}$/;
// Exactly major.minor.patch: a range, a tag or a prerelease never names one released payload.
const RELEASE_VERSION = /^\d+\.\d+\.\d+$/;

export interface MpwBundlePin { readonly version: string; readonly manifestSha256: string }
/** Where a bundle is and what it must be. Tests build their own fixture bundle and pin it; a server uses its active one (`active.ts`). */
export interface MpwBundleSource { readonly root: string; readonly pin: MpwBundlePin }

export class MpwBundleError extends Error {
  constructor(message: string) { super(message); this.name = "MpwBundleError"; }
}

/** The one test of a version's form. Verification here and the Claude lane both ask it, so neither accepts what the other refuses. */
export function isMpwReleaseVersion(value: unknown): value is string {
  return typeof value === "string" && RELEASE_VERSION.test(value);
}

/** The bundle shipped with the app, with the pin in code. */
export function bundledMpwSource(): MpwBundleSource {
  return { root: fileURLToPath(new URL("../../resources/mpw", import.meta.url)), pin: PINNED_MPW };
}

export interface VerifiedMpwBundle {
  readonly version: string;
  readonly manifestSha256: string;
  /** The plugin directory (`<root>/plugin`), whose every file was just verified. Safe to hand to `--plugin-dir`. */
  readonly pluginDir: string;
  readonly files: ReadonlyMap<string, { readonly sha256: string; readonly bytes: number }>;
  /** Text of a file requested through `keep`, exactly the bytes that were hashed. */
  text(path: string): string;
}

interface ManifestFile { path: string; sha256: string; bytes: number }

const sha256 = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
const plain = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** A relative, forward-slash path that stays inside the plugin directory. The one rule for a manifest entry and for a file about to be written. */
export function isMpwBundlePath(path: unknown): path is string {
  if (typeof path !== "string" || !path || path.length > 300 || path.includes("\0") || path.includes("\\") || path.startsWith("/")) return false;
  return path.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

function parseManifest(text: string, pin: MpwBundlePin): ManifestFile[] {
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new MpwBundleError("manifest is not JSON"); }
  if (!plain(value) || value.schema !== MPW_BUNDLE_SCHEMA) throw new MpwBundleError("unsupported manifest schema");
  if (!isMpwReleaseVersion(pin.version)) throw new MpwBundleError("pinned version is not major.minor.patch");
  if (value.version !== pin.version || value.license !== "MIT") throw new MpwBundleError("manifest version or licence differs from the pinned one");
  const files = value.files;
  if (!Array.isArray(files) || files.length === 0 || files.length > MAX_FILES) throw new MpwBundleError("manifest file list is missing or too long");
  const seen = new Set<string>();
  let total = 0, previous = "";
  const list = files.map((entry): ManifestFile => {
    if (!plain(entry) || !isMpwBundlePath(entry.path) || typeof entry.sha256 !== "string" || !SHA256.test(entry.sha256)
      || typeof entry.bytes !== "number" || !Number.isSafeInteger(entry.bytes) || entry.bytes < 0) throw new MpwBundleError("manifest has a malformed file entry");
    if (seen.has(entry.path) || entry.path <= previous) throw new MpwBundleError("manifest files are duplicated or out of order");
    seen.add(entry.path);
    previous = entry.path;
    total += entry.bytes;
    return { path: entry.path, sha256: entry.sha256, bytes: entry.bytes };
  });
  if (total > MAX_TOTAL_BYTES) throw new MpwBundleError("bundle is larger than allowed");
  for (const required of REQUIRED_FILES) if (!seen.has(required)) throw new MpwBundleError(`manifest lacks ${required}`);
  return list;
}

async function listTree(base: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile()) out.push(relative(base, full).split(sep).join("/"));
      else throw new MpwBundleError(`${relative(base, full)} is not a regular file`);
      if (out.length > MAX_FILES) throw new MpwBundleError("bundle has too many files");
    }
  };
  await walk(base);
  return out.sort();
}

function checkIdentity(texts: Map<string, string>, version: string): void {
  for (const manifest of [".claude-plugin/plugin.json", ".codex-plugin/plugin.json"]) {
    let metadata: unknown;
    try { metadata = JSON.parse(texts.get(manifest) ?? ""); } catch { throw new MpwBundleError(`${manifest} is not JSON`); }
    if (!plain(metadata) || metadata.name !== "mpw" || metadata.version !== version || metadata.license !== "MIT") {
      throw new MpwBundleError(`${manifest} is not the pinned MPW ${version} (MIT)`);
    }
  }
  for (const licence of ["LICENSE", "skills/mpw/LICENSE"]) {
    const text = texts.get(licence) ?? "";
    if (!text.startsWith("MIT License") || !text.includes("Permission is hereby granted")) throw new MpwBundleError(`${licence} is not the MIT licence text`);
  }
  if (!(texts.get("skills/mpw/SKILL.md") ?? "").includes(`version: "${version}"`)) throw new MpwBundleError("SKILL.md is not the pinned version");
}

/**
 * Verifies the whole bundle against its pin and returns the text of the files named in `keep` (the bytes that were hashed,
 * so a file cannot change between the check and its use). Throws MpwBundleError on any difference.
 */
export async function verifyMpwBundle(source: MpwBundleSource = bundledMpwSource(), keep: readonly string[] = []): Promise<VerifiedMpwBundle> {
  const manifestPath = join(source.root, "manifest.json");
  let manifestBytes: Buffer;
  try {
    const info = await lstat(manifestPath);
    if (!info.isFile() || info.size > MAX_MANIFEST_BYTES) throw new MpwBundleError("manifest is not a regular file of a sane size");
    manifestBytes = await readFile(manifestPath);
  } catch (error) {
    if (error instanceof MpwBundleError) throw error;
    throw new MpwBundleError("manifest cannot be read");
  }
  const manifestSha256 = sha256(manifestBytes);
  if (manifestSha256 !== source.pin.manifestSha256) throw new MpwBundleError("manifest differs from the pinned one");
  const entries = parseManifest(manifestBytes.toString("utf8"), source.pin);

  const pluginDir = join(source.root, "plugin");
  let onDisk: string[];
  try {
    onDisk = await listTree(pluginDir);
  } catch (error) {
    if (error instanceof MpwBundleError) throw error;
    throw new MpwBundleError("plugin directory cannot be read");
  }
  const listed = entries.map((entry) => entry.path);
  if (onDisk.length !== listed.length || onDisk.some((path, index) => path !== listed[index])) throw new MpwBundleError("plugin directory does not hold exactly the listed files");

  const wanted = new Set([...keep, ...REQUIRED_FILES]);
  const texts = new Map<string, string>();
  for (const entry of entries) {
    const file = join(pluginDir, entry.path);
    let bytes: Buffer;
    try {
      if (!(await lstat(file)).isFile()) throw new MpwBundleError(`${entry.path} is not a regular file`);
      bytes = await readFile(file);
    } catch (error) {
      if (error instanceof MpwBundleError) throw error;
      throw new MpwBundleError(`${entry.path} cannot be read`);
    }
    if (bytes.length !== entry.bytes || sha256(bytes) !== entry.sha256) throw new MpwBundleError(`${entry.path} differs from the manifest`);
    if (wanted.has(entry.path)) texts.set(entry.path, bytes.toString("utf8"));
  }
  for (const name of keep) if (!texts.has(name)) throw new MpwBundleError(`${name} is not part of the bundle`);
  checkIdentity(texts, source.pin.version);

  const files = new Map(entries.map((entry) => [entry.path, { sha256: entry.sha256, bytes: entry.bytes }] as const));
  return {
    version: source.pin.version, manifestSha256, pluginDir, files,
    text(path: string) {
      const value = texts.get(path);
      if (value === undefined) throw new MpwBundleError(`${path} was not requested`);
      return value;
    },
  };
}
