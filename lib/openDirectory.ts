import { type SpawnOptions, spawn } from "node:child_process";
import { access, constants, stat } from "node:fs/promises";

import { errInfo } from "./errInfo.js";
interface DirectoryOpenerChild {
  on(event: "error", listener: (err: Error) => void): unknown;
  on(event: "exit", listener: (code: number | null) => void): unknown;
  unref?(): void;
}

export interface OpenDirectoryOptions {
  platform?: NodeJS.Platform;
  spawnImpl?(command: string, args: string[], options: SpawnOptions): DirectoryOpenerChild;
  settleMs?: number;
}
interface OpenDirectoryResult { ok: boolean; code?: string; error?: string; }

async function checkDirectory(dir: string) {
  try {
    if (!(await stat(dir)).isDirectory()) {
      return { ok: false, code: "DIRECTORY_NOT_DIRECTORY", error: "The configured path is not a folder." };
    }
    await access(dir, constants.R_OK | constants.X_OK);
    return null;
  } catch (error) {
    const err = errInfo(error);
    return { ok: false, code: err.code === "ENOENT" ? "DIRECTORY_NOT_FOUND"
      : err.code === "EACCES" || err.code === "EPERM" ? "DIRECTORY_ACCESS_DENIED"
        : "DIRECTORY_CHECK_FAILED", error: err.message };
  }
}

export async function openDirectory(dir: string, options: OpenDirectoryOptions = {}) {
  const failure = await checkDirectory(dir);
  if (failure) return failure;
  const platform = options.platform || process.platform;
  const spawnImpl = options.spawnImpl || spawn;
  const settleMs = typeof options.settleMs === "number" && Number.isFinite(options.settleMs) ? options.settleMs : 10_000;
  const command =
    platform === "darwin" ? "open"
    : platform === "win32" ? "explorer"
    : "xdg-open";
  return launchDirectoryOpener(dir, platform, command, spawnImpl, settleMs);
}

function launchDirectoryOpener(dir: string, platform: NodeJS.Platform, command: string,
  spawnImpl: NonNullable<OpenDirectoryOptions["spawnImpl"]>, settleMs: number) {
  return new Promise<OpenDirectoryResult>((resolve) => {
    try {
      const isWin = platform === "win32";
      const child = spawnImpl(command, [dir], {
        detached: !isWin,
        stdio: "ignore",
        windowsHide: !isWin,
      });
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const done = (result: { ok: boolean; code?: string; error?: string }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      };
      child.on("error", (err: Error) => {
        done({ ok: false, code: "DIRECTORY_OPEN_FAILED", error: err.message || String(err) });
      });
      child.on("exit", (code: number | null) => {
        if (platform === "win32" && (code === 0 || code === 1)) {
          done({ ok: true });
          return;
        }
        if (code === 0) done({ ok: true });
        else done({ ok: false, code: "DIRECTORY_OPEN_FAILED", error: `${command} exited with code ${code}` });
      });
      child.unref?.();
      timer = setTimeout(() => done({ ok: false, code: "DIRECTORY_OPEN_UNCONFIRMED",
        error: "The folder opener did not confirm completion. Check the folder window before retrying." }), settleMs);
    } catch (e) {
      const err = errInfo(e);
      resolve({ ok: false, code: "DIRECTORY_OPEN_FAILED", error: err.message || String(err.raw) });
    }
  });
}
