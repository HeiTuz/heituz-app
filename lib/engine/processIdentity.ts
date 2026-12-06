import { spawnSync } from "node:child_process";

/**
 * Whether the process that owns an attempt is still the one that wrote it. A pid alone is not
 * an identity: the operating system recycles them, so a dead app's attempt would look owned by
 * whatever process got its pid next. The owner is therefore recorded with its start time, and
 * "still running" means the pid exists AND started when the attempt says.
 */

/**
 * Allowed difference between a recorded and a freshly read start time. `ps` reports whole seconds and a
 * process computes its own start from its uptime, so the two readings of one process differ by up to
 * a second or two; a recycled pid belongs to a process that started minutes or more later.
 */
export const START_TIME_TOLERANCE_MS = 3_000;

export type ProcessStartReader = (pid: number) => number | null;

export function processAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid < 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * When the process started (ms since the epoch, whole seconds), or null where it cannot be
 * read: no `ps` (Windows), no such process, an output that does not parse. Callers treat null
 * as "cannot tell" and fall back to the pid alone.
 */
export const processStartTime: ProcessStartReader = (pid) => {
  if (!Number.isInteger(pid) || pid < 1) return null;
  const result = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], {
    env: { ...process.env, LC_ALL: "C" }, encoding: "utf8", timeout: 2_000, windowsHide: true,
  });
  if (result.error || result.status !== 0) return null;
  const parsed = Date.parse(String(result.stdout).trim());
  return Number.isFinite(parsed) ? parsed : null;
};

let ownStart: number | undefined;

/**
 * This process's start time, from its own uptime (whole seconds, like `ps`). It does not launch `ps`:
 * the engine is constructed in places that must never start a child process, and "when did I start"
 * needs no one else's answer. Another process's start time still comes from `ps`, only when an
 * attempt of a different live process has to be judged. A reader passed in replaces both (tests).
 */
export function ownProcessStartTime(read?: ProcessStartReader): number | null {
  if (read) return read(process.pid);
  return (ownStart ??= Math.floor((Date.now() - process.uptime() * 1000) / 1000) * 1000);
}

export interface OwnerIdentity {
  readonly ownerPid: number;
  readonly ownerStartedAt: number | null;
}

/**
 * True when the owner may still be running. Unsure answers favour "running": settling a live
 * process's attempt would be worse than leaving a dead one for the next check.
 */
export function ownerMayBeRunning(owner: OwnerIdentity, read: ProcessStartReader = processStartTime): boolean {
  if (!processAlive(owner.ownerPid)) return false;
  if (owner.ownerStartedAt === null) return true;
  // This very process needs no `ps`: it knows when it started (and a default reader would start a child process for it).
  const actual = owner.ownerPid === process.pid && read === processStartTime ? ownProcessStartTime() : read(owner.ownerPid);
  if (actual === null) return true;
  return Math.abs(actual - owner.ownerStartedAt) <= START_TIME_TOLERANCE_MS;
}
