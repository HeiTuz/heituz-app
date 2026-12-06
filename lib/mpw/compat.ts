import { realpathSync } from "node:fs";
import { join } from "node:path";
import { isMpwBundlePath, MPW_BUNDLE_LIMITS, MPW_BUNDLE_REQUIRED_FILES, MpwBundleError, verifyMpwBundle, type MpwBundleSource } from "./bundle.js";
import { loadInstalledMpwPolicy, loadInstalledMpwWritingPolicy } from "./installed-policy.js";
import { claudePluginIdentityOk } from "./local-claude.js";

/**
 * What a downloaded MPW must pass before this app works with it. A signature says who released a payload; these checks say
 * that this build can read it: only the files the app reads, exactly as the manifest lists them, with the headings the
 * server loader cuts by and the identity the Claude lane requires. A payload that fails any of them is never activated.
 */

const ROOT_FILES: ReadonlySet<string> = new Set(MPW_BUNDLE_REQUIRED_FILES);
const REFERENCES = "skills/mpw/references/";
// Text the app or the Claude lane reads. Nothing that could be run, and no dot-file.
const REFERENCE_NAME = /^[^.][^/]*\.(?:md|txt|json)$/;

/** The files a payload may hold: the five root files and text under `skills/mpw/references/`. */
export function isMpwPayloadPath(path: unknown): path is string {
  if (!isMpwBundlePath(path)) return false;
  if (ROOT_FILES.has(path)) return true;
  if (!path.startsWith(REFERENCES)) return false;
  const parts = path.slice(REFERENCES.length).split("/");
  const name = parts.pop() ?? "";
  return parts.every((part) => !part.startsWith(".")) && (name === "LICENSE" || REFERENCE_NAME.test(name));
}

/**
 * The path and size rules for a whole payload, as a reason or `null`. Asked with the declared entries before a single file
 * is written, and again with the verified ones.
 */
export function checkMpwPayloadEntries(entries: Iterable<{ readonly path: string; readonly bytes: number }>): string | null {
  const seen = new Set<string>(), folded = new Set<string>();
  let total = 0;
  for (const entry of entries) {
    if (!isMpwPayloadPath(entry.path)) return "a file is outside what a payload may hold";
    if (!Number.isSafeInteger(entry.bytes) || entry.bytes < 0) return "a file has no sane size";
    // Two names that differ only in case are one file on a case-insensitive disk.
    const lower = entry.path.toLowerCase();
    if (folded.has(lower)) return "two files have the same name";
    seen.add(entry.path);
    folded.add(lower);
    total += entry.bytes;
    if (seen.size > MPW_BUNDLE_LIMITS.files) return "too many files";
    if (total > MPW_BUNDLE_LIMITS.totalBytes) return "payload is larger than allowed";
  }
  for (const required of MPW_BUNDLE_REQUIRED_FILES) if (!seen.has(required)) return `payload lacks ${required}`;
  return null;
}

export type MpwCompatCheck = "bundle" | "paths" | "loader" | "claude";
export type MpwCompatResult = { readonly ok: true } | { readonly ok: false; readonly check: MpwCompatCheck; readonly reason: string };

export interface MpwCompatOptions {
  /** The Claude lane's identity check. On before activation; a server start re-runs the other three only. */
  readonly claudeLane?: boolean | undefined;
}

const failed = (check: MpwCompatCheck, reason: string): MpwCompatResult => ({ ok: false, check, reason });

/** Every server loader over the payload, each of which verifies the whole bundle again. A changed heading fails here. */
async function loaderDryRun(source: MpwBundleSource): Promise<boolean> {
  try {
    await loadInstalledMpwWritingPolicy(source, false);
    await loadInstalledMpwWritingPolicy(source, true);
    await loadInstalledMpwPolicy(source);
    return true;
  } catch { return false; }
}

function claudeIdentity(source: MpwBundleSource): boolean {
  try { return claudePluginIdentityOk(realpathSync(join(source.root, "plugin")), source.pin.version); } catch { return false; }
}

/**
 * Runs the checks on an unpacked payload (`<root>/manifest.json` and `<root>/plugin/**`) against its pin. Never throws.
 * The bundle is verified first, so the path rules are applied to the files that are really there.
 */
export async function checkMpwBundleCompat(source: MpwBundleSource, options: MpwCompatOptions = {}): Promise<MpwCompatResult> {
  try {
    let entries: { path: string; bytes: number }[];
    try {
      const bundle = await verifyMpwBundle(source);
      entries = [...bundle.files].map(([path, file]) => ({ path, bytes: file.bytes }));
    } catch (error) {
      return failed("bundle", error instanceof MpwBundleError ? error.message : "bundle cannot be read");
    }
    const paths = checkMpwPayloadEntries(entries);
    if (paths) return failed("paths", paths);
    if (!(await loaderDryRun(source))) return failed("loader", "the server loader cannot read this payload");
    if (options.claudeLane !== false && !claudeIdentity(source)) return failed("claude", "the Claude lane does not accept this plugin directory");
    return { ok: true };
  } catch {
    return failed("bundle", "bundle cannot be checked");
  }
}
