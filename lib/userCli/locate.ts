/**
 * Finds a CLI the user installed in a list of directories, and refuses anything this app ships.
 *
 * HeiTuz does not bundle Codex or Claude Code (plan decision 9, 2026-10-13); a CLI is only ever the
 * one the user put on their machine. A candidate that lives inside the app's own tree (the
 * `@openai/codex` package under the app's node_modules, or the packaged resources) is skipped even
 * when a PATH entry points at it, so a bundled copy can never be mistaken for the user's.
 *
 * A file the current user cannot safely run is reported on its own ("not executable"), not as
 * missing: no execute bit, a directory or special file, or a place another user could swap it:
 * the file is writable by its group or by anyone, is owned by someone other than the user or root,
 * or sits in a directory anyone can write to (a sticky bit does not make that safe for a file the
 * app is about to run) that the user or root does not own. A directory writable by its group is
 * accepted when the user or root owns it: on macOS that is the admin group of Homebrew's bin.
 *
 * MUST stay a leaf module: only node built-ins.
 */
import { accessSync, constants, realpathSync, statSync, type Stats } from "node:fs";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

export type NotExecutableReason = "not_a_file" | "no_execute_bit" | "unsafe_location";

export type Located =
  | { readonly kind: "found"; readonly path: string; readonly real: string }
  | { readonly kind: "not_executable"; readonly path: string; readonly reason: NotExecutableReason }
  | { readonly kind: "none"; readonly skippedBundled: boolean };

export interface LocateOptions {
  readonly platform?: NodeJS.Platform;
  /** Trees that belong to this app; a candidate resolving into one is not the user's. */
  readonly appRoots?: readonly string[];
  /** The user running the app (tests). */
  readonly uid?: number;
}

/** The app's own tree: this module sits at <root>/lib/userCli, and a packaged app adds its resources directory. */
export function defaultAppRoots(): string[] {
  const roots = [join(dirname(fileURLToPath(import.meta.url)), "..", "..", "node_modules")];
  const resources = (process as { resourcesPath?: string }).resourcesPath;
  if (resources) roots.push(resources);
  return roots;
}

function realOrSelf(path: string): string {
  try { return realpathSync(path); } catch { return path; }
}

function insideAny(real: string, roots: readonly string[]): boolean {
  return roots.some((root) => { const base = realOrSelf(root); return real === base || real.startsWith(base + sep); });
}

function candidateNames(name: string, platform: NodeJS.Platform): string[] {
  return platform === "win32" ? [`${name}.cmd`, `${name}.exe`, name] : [name];
}

function ownedByUserOrRoot(stats: Stats, uid: number | undefined): boolean {
  return uid === undefined || stats.uid === uid || stats.uid === 0;
}

function unsafeOnPosix(path: string, stats: Stats, uid: number | undefined): boolean {
  if ((stats.mode & 0o022) !== 0 || !ownedByUserOrRoot(stats, uid)) return true;
  const dir = statSync(dirname(path), { throwIfNoEntry: false });
  return Boolean(dir && (dir.mode & 0o002) !== 0 && !ownedByUserOrRoot(dir, uid));
}

function refusal(path: string, stats: Stats, platform: NodeJS.Platform, uid: number | undefined): NotExecutableReason | null {
  if (!stats.isFile()) return "not_a_file";
  if (platform === "win32") return null;
  if ((stats.mode & 0o111) === 0) return "no_execute_bit";
  try { accessSync(path, constants.X_OK); } catch { return "no_execute_bit"; }
  return unsafeOnPosix(path, stats, uid) ? "unsafe_location" : null;
}

/** The first runnable `name` in `dirs`; otherwise why the nearest candidate cannot run, or that none exists. */
export function locateCli(name: string, dirs: readonly string[], options: LocateOptions = {}): Located {
  const platform = options.platform ?? process.platform;
  const roots = options.appRoots ?? defaultAppRoots();
  const uid = options.uid ?? (typeof process.getuid === "function" ? process.getuid() : undefined);
  let blocked: Located | null = null;
  let skippedBundled = false;
  for (const dir of dirs) {
    for (const file of candidateNames(name, platform)) {
      const path = join(dir, file);
      const stats = statSync(path, { throwIfNoEntry: false });
      if (!stats) continue;
      const real = realOrSelf(path);
      if (insideAny(real, roots)) { skippedBundled = true; continue; }
      const reason = refusal(path, stats, platform, uid);
      if (reason) { blocked ??= { kind: "not_executable", path, reason }; continue; }
      return { kind: "found", path, real };
    }
  }
  return blocked ?? { kind: "none", skippedBundled };
}
