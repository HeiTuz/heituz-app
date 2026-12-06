import { readdir, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import type Database from "better-sqlite3";
import { discardStaged, isStagingName } from "../atomicPublish.js";
import { logEvent } from "../logger.js";
import { discardReceived, listReceivedIds } from "./receivedStore.js";
import type { CommitIntent } from "./records.js";

/**
 * Removes staging files that nothing refers to. A staging file is where a result waits before it
 * is linked to its final name, so it can hold a paid image: any file a commit intent in the ledger
 * names is evidence and stays, whatever its age. Only a file that no intent names (a crash before
 * the intent was recorded, an interrupted publish elsewhere) and that is older than `minAgeMs` is
 * removed; a young one may belong to a write in progress.
 */

export interface StagingCleanupResult {
  readonly removed: string[];
  readonly referenced: number;
  readonly tooYoung: number;
}

function referencedStagingPaths(db: Database.Database): Set<string> {
  const paths = new Set<string>();
  const rows = db.prepare("SELECT commit_intent AS intent FROM attempts WHERE commit_intent IS NOT NULL").all() as Array<{ intent: string }>;
  for (const { intent } of rows) {
    try {
      const parsed = JSON.parse(intent) as CommitIntent;
      for (const pair of [parsed, ...(parsed.extras ?? [])]) {
        for (const path of [pair.image?.staging, pair.sidecar?.staging]) if (path) paths.add(resolve(path));
      }
    } catch {
      // An unreadable intent names nothing we can tell; the age rule still protects recent files.
    }
  }
  return paths;
}

export async function cleanupOrphanStaging(
  db: Database.Database, generatedDir: string, options: { minAgeMs: number; now?: number },
): Promise<StagingCleanupResult> {
  const now = options.now ?? Date.now();
  const names = (await readdir(generatedDir).catch(() => [] as string[])).filter(isStagingName);
  const referenced = referencedStagingPaths(db);
  const result: StagingCleanupResult = { removed: [], referenced: 0, tooYoung: 0 };
  const counts = { referenced: 0, tooYoung: 0 };
  for (const name of names) {
    const path = join(generatedDir, name);
    if (referenced.has(resolve(path))) { counts.referenced++; continue; }
    const info = await stat(path).catch(() => null);
    if (!info) continue;
    if (now - info.mtimeMs < options.minAgeMs) { counts.tooYoung++; continue; }
    await discardStaged({ stagingPath: path });
    result.removed.push(name);
  }
  logEvent("engine", "staging_cleanup", { removed: result.removed.length, referenced: counts.referenced, tooYoung: counts.tooYoung });
  return { ...result, ...counts };
}

/**
 * Removes the provider's bytes kept in the recovery folder for attempts whose result the ledger already holds. A folder
 * of an attempt that is not succeeded stays whatever its age: it may be the only copy of a paid image. A folder no
 * attempt of this ledger knows (another database, a crash before the row was written) is left for `minAgeMs`.
 */
export async function cleanupReceivedFolders(
  db: Database.Database, recoveryDir: string, options: { minAgeMs: number; now?: number },
): Promise<{ removed: string[]; kept: number }> {
  const now = options.now ?? Date.now();
  const removed: string[] = [];
  let kept = 0;
  for (const attemptId of await listReceivedIds(recoveryDir)) {
    const row = db.prepare("SELECT status FROM attempts WHERE id = ?").get(attemptId) as { status: string } | undefined;
    const info = await stat(join(recoveryDir, attemptId)).catch(() => null);
    const stale = info !== null && now - info.mtimeMs >= options.minAgeMs;
    if (row?.status === "succeeded" || (!row && stale)) {
      await discardReceived(recoveryDir, attemptId);
      removed.push(attemptId);
    } else {
      kept += 1;
    }
  }
  if (removed.length) logEvent("engine", "received_cleanup", { removed: removed.length, kept });
  return { removed, kept };
}
