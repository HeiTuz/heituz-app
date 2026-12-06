import { getDb } from '../db.js';
import { ownerMayBeRunning, ownProcessStartTime } from '../engine/processIdentity.js';
import { createDbKieTaskStore } from './dbTaskStore.js';
import type { KieReceipt } from './taskStore.js';

export function listKieReceipts(): KieReceipt[] {
  const rows = getDb().prepare("SELECT value FROM _meta WHERE key LIKE 'provider.kie.%'").all() as { value: string }[];
  return rows.map(row => JSON.parse(row.value) as KieReceipt);
}
// A pid alone is not an identity (the OS recycles them): the owner is the pid AND the start time it was recorded
// with, the same judgment the execution ledger makes for its attempts. A receipt without a start time (written
// before it was recorded) falls back to the pid, and an unsure answer favours "still running": taking over a live
// process's receipt would be worse than waiting for a dead one.
// The transaction prevents two local servers from taking the same dead owner.
// A live owner (including this process's normal execution) is never stolen.
export async function claimKieRecovery(id: string): Promise<KieReceipt | null> {
  return getDb().transaction(() => {
    const receipt = listKieReceipts().find(row => row.requestId === id);
    if (!receipt || receipt.canceled) return null;
    if (ownerMayBeRunning({ ownerPid: receipt.ownerPid ?? 0, ownerStartedAt: receipt.ownerStartedAt ?? null })) return null;
    receipt.ownerPid = process.pid;
    const startedAt = ownProcessStartTime();
    if (startedAt === null) delete receipt.ownerStartedAt; else receipt.ownerStartedAt = startedAt;
    getDb().prepare("UPDATE _meta SET value = ? WHERE key LIKE 'provider.kie.%' AND json_extract(value, '$.requestId') = ?")
      .run(JSON.stringify(receipt), id);
    return receipt;
  })();
}
export async function kieTaskMeta(id: string) {
  const receipt = await createDbKieTaskStore().read(id);
  return receipt ? { taskId: receipt.taskId ?? null, state: receipt.status } : undefined;
}
export async function markKieSaved(id: string, filename: string) {
  const store = createDbKieTaskStore(), receipt = await store.read(id);
  if (receipt) { receipt.savedFilename = filename; await store.write(receipt); }
}
export async function releaseKieOwner(id: string) {
  const store = createDbKieTaskStore(), receipt = await store.read(id);
  if (receipt?.ownerPid === process.pid) { receipt.ownerPid = 0; delete receipt.ownerStartedAt; await store.write(receipt); }
}
export function markKieCanceled(id: string) {
  getDb().prepare("UPDATE _meta SET value=json_set(value, '$.canceled', json('true')) WHERE key LIKE 'provider.kie.%' AND json_extract(value, '$.requestId') = ?").run(id);
}
/**
 * Takes back the cancel flag of a receipt. The flag keeps an automatic restart from resuming a job the user stopped;
 * when the ledger holds the attempt in doubt because the cancel came after submission, the user's own "look again"
 * is the explicit request to ask KIE (GET only) about the task, so the flag is lifted for that lookup.
 */
export function clearKieCanceled(id: string) {
  getDb().prepare("UPDATE _meta SET value=json_remove(value, '$.canceled') WHERE key LIKE 'provider.kie.%' AND json_extract(value, '$.requestId') = ?").run(id);
}
