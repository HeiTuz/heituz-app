import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const testDir = mkdtempSync(join(tmpdir(), "imggen2-agent-queue-restart-"));
process.env.IMGGEN2_CONFIG_DIR = testDir;
process.env.IMGGEN2_DB_PATH = join(testDir, "sessions.db");
const db = await import("../lib/db.ts");
const { createAgentSession } = await import("../lib/agentStore.ts");
const { claimNextAgentQueueItem, createAgentQueueItem, retryAgentQueueItem } = await import("../lib/agentQueueStore.ts");
const { ensureAgentQueueWorker, stopAgentQueueWorker } = await import("../lib/agentQueueWorker.ts");
const { startJob, listJobs } = await import("../lib/inflight.ts");

after(() => {
  stopAgentQueueWorker();
  db.closeDb();
  rmSync(testDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test("restart recovery closes the dead run's inflight row so a retry can reuse the requestId", () => {
  const session = createAgentSession({ title: "restart" });
  const item = createAgentQueueItem({ sessionId: session.id, prompt: "dies with the server" });
  assert.equal(claimNextAgentQueueItem({ maxGlobalRunning: 2, maxSessionRunning: 1 })?.id, item.id);
  assert.deepEqual(startJob({ requestId: item.requestId, kind: "agent_queue", prompt: item.prompt }), { ok: true });

  ensureAgentQueueWorker({} as never);

  assert.equal(listJobs().some((job) => job.requestId === item.requestId), false);
  assert.equal(retryAgentQueueItem(item.id), true);
  assert.deepEqual(startJob({ requestId: item.requestId, kind: "agent_queue", prompt: item.prompt }), { ok: true });
});
