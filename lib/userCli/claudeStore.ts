/**
 * The official Claude Code native installer's own store of builds, and the native-build check, shared by the MPW Claude engine
 * (lib/mpw/claude-cli.ts) and the settings screen's CLI status (./status.ts) so that both judge the same file.
 *
 * The installer keeps every build it downloaded under ~/.local/share/claude/versions, each file named after its version
 * (`2.1.319`); the `claude` it puts in ~/.local/bin links to one of them. A wrapper script or a refused `claude` on the search
 * path does not hide these builds: the newest one that passes every check a build on the search path has to pass is used.
 *
 * MUST stay a leaf module apart from ./locate and ./versions.
 */
import { closeSync, openSync, readdirSync, readSync } from "node:fs";
import { basename, join } from "node:path";
import { locateCli, type Located, type LocateOptions } from "./locate.js";
import { compareVersions, versionSupported } from "./versions.js";

/**
 * Where the official native installer keeps every build it downloaded, each file named after its version (`2.1.319`); the
 * `claude` it puts in ~/.local/bin links to one of them. The same place on macOS and Linux.
 */
export function claudeVersionsDir(home: string): string {
  return join(home, ".local", "share", "claude", "versions");
}

function header(real: string, length: number): Buffer {
  const bytes = Buffer.alloc(length), file = openSync(real, "r");
  try { readSync(file, bytes, 0, length, 0); } finally { closeSync(file); }
  return bytes;
}

/** A 64-bit little-endian Mach-O (the macOS native build). */
const isMachO64 = (bytes: Buffer) => bytes.subarray(0, 4).toString("hex") === "cffaedfe";

/**
 * A 64-bit little-endian ELF executable or position-independent executable (the Linux native build): magic, ELFCLASS64,
 * ELFDATA2LSB, and e_type ET_EXEC or ET_DYN. A shell script, an npm shim or a shared library's data is none of these.
 */
function isElf64Executable(bytes: Buffer): boolean {
  if (bytes.length < 18 || bytes.subarray(0, 4).toString("hex") !== "7f454c46" || bytes[4] !== 2 || bytes[5] !== 1) return false;
  const type = bytes.readUInt16LE(16);
  return type === 2 || type === 3;
}

/** Whether the real file is the platform's native build (a 64-bit Mach-O on macOS, a 64-bit ELF executable on Linux). */
export function isNativeBuild(real: string, platform: NodeJS.Platform): boolean {
  try { return platform === "darwin" ? isMachO64(header(real, 4)) : isElf64Executable(header(real, 18)); } catch { return false; }
}

/**
 * The newest build in the native installer's store that passes every check a build on the search path has to pass, or null.
 * Only names that are a version in the supported range are looked at, newest first; each one goes through locateCli (the
 * same owner, mode, directory and app-tree rules, links followed the same way), its real file has to carry that same name
 * (so the version is read from the name and nothing is run), and it has to be the native build. One that fails is skipped
 * and the next older one is tried, the way locateCli moves past a refused candidate to the next directory.
 */
export function claudeStoreBuild(home: string, platform: NodeJS.Platform, locate: LocateOptions): string | null {
  const dir = claudeVersionsDir(home);
  let names: string[];
  try { names = readdirSync(dir); } catch { return null; }
  const candidates = names.filter((name) => /^\d+\.\d+\.\d+$/.test(name) && versionSupported("claude", name)).sort((a, b) => compareVersions(b, a));
  for (const name of candidates) {
    const hit = locateCli(name, [dir], locate);
    if (hit.kind === "found" && basename(hit.real) === name && isNativeBuild(hit.real, platform)) return hit.real;
  }
  return null;
}

/**
 * Whether the store is looked at instead of the search path's `claude`, once no path was named outright: the platform has a
 * native installer, and the first `claude` the search found is not a native build (none at all, one locateCli refused, or a
 * wrapper script). A native build on the search path, even one outside the supported range, is never replaced. The settings
 * screen asks this; findClaudeCli reaches the same answer by falling through its native check.
 */
export function storeReplacesSearch(found: Located, platform: NodeJS.Platform): boolean {
  if (platform !== "darwin" && platform !== "linux") return false;
  return !(found.kind === "found" && isNativeBuild(found.real, platform));
}
