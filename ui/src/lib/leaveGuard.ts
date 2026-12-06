/** A screen holding work that leaving would throw away; resolves true when it may be left. */
export type LeaveGuard = () => Promise<boolean>;

let slot: { guard: LeaveGuard } | null = null;
let asking = false;

/** Registers the one guard; the returned function removes it only while it is still the registered one. */
export function setLeaveGuard(guard: LeaveGuard): () => void {
  const entry = { guard };
  slot = entry;
  return () => { if (slot === entry) slot = null; };
}

/**
 * Runs `go` once the registered guard (if any) agrees. A second request while one is being asked, a no, an error, or a guard
 * that changed while asking all leave without running `go`. Returns whether `go` ran.
 */
export async function runLeaveGuarded(go: () => void): Promise<boolean> {
  if (asking) return false;
  const entry = slot;
  if (!entry) { go(); return true; }
  asking = true;
  try {
    const ok = await entry.guard();
    if (!ok || slot !== entry) return false;
    go();
    return true;
  } catch {
    return false;
  } finally {
    asking = false;
  }
}

/** Test hook. */
export function resetLeaveGuardForTests(): void {
  slot = null;
  asking = false;
}
