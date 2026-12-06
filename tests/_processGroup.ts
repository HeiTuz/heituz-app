import { spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

/**
 * A fixture child is started detached, so its pid is also its process-group id and every
 * descendant (`node --test` re-spawns the test file as a grandchild) stays in that group.
 * Killing only the child pid orphans the grandchild; killing the group does not.
 * Windows has no process groups here; `taskkill /T` walks the tree instead.
 */
export const DETACHED_GROUP = process.platform !== "win32";

/** True while any process of the group is still alive (a zombie counts until it is reaped). */
export function groupAlive(pgid: number): boolean {
  if (!DETACHED_GROUP) return false;
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * SIGKILL the whole group. A group that is already gone is not an error. macOS answers EPERM
 * (not ESRCH) when the only members left are zombies awaiting reaping; nothing is running
 * then, so it counts as gone too. waitGroupGone still decides whether the group emptied.
 */
export function killGroup(pgid: number): void {
  if (!DETACHED_GROUP) {
    spawnSync("taskkill", ["/pid", String(pgid), "/T", "/F"], { timeout: 5_000 });
    return;
  }
  try {
    process.kill(-pgid, "SIGKILL");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ESRCH" && code !== "EPERM") throw error;
  }
}

/** Waits for the group to empty (zombies are reaped asynchronously); true if it did. */
export async function waitGroupGone(pgid: number, timeoutMs = 3_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (groupAlive(pgid)) {
    if (Date.now() >= deadline) return false;
    await sleep(25);
  }
  return true;
}
