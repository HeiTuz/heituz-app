import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const testDir = mkdtempSync(join(tmpdir(), "imggen2-agent-queue-overflow-"));
process.env.IMGGEN2_CONFIG_DIR = testDir;
process.env.IMGGEN2_DB_PATH = join(testDir, "sessions.db");
const db = await import("../lib/db.ts");
const { createAgentSession, getAgentWorkspacePayload } = await import("../lib/agentStore.ts");
const {
  cancelAgentQueueItem, claimNextAgentQueueItem, completeAgentQueueItem,
  createAgentQueueItem, getAgentQueueItem, listAgentQueueItems,
} = await import("../lib/agentQueueStore.ts");
const limits = { maxGlobalRunning: 2, maxSessionRunning: 1 };

after(() => {
  db.closeDb();
  rmSync(testDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test("large queues retain every active item and its cancellation action while limiting terminal history", () => {
  const session = createAgentSession({ title: "large queue" });
  for (let index = 0; index < 85; index += 1) {
    const item = createAgentQueueItem({ sessionId: session.id, prompt: `history ${index}` });
    assert.equal(claimNextAgentQueueItem(limits)?.id, item.id);
    completeAgentQueueItem(item.id, []);
  }
  const running = createAgentQueueItem({ sessionId: session.id, prompt: "running" });
  assert.equal(claimNextAgentQueueItem(limits)?.id, running.id);
  const queuedIds = Array.from({ length: 85 }, (_, index) => {
    const item = createAgentQueueItem({ sessionId: session.id, prompt: `queued ${index}` });
    db.getDb().prepare("UPDATE agent_queue_items SET created_at = ? WHERE id = ?").run(index, item.id);
    return item.id;
  });
  const other = createAgentSession({ title: "other session" });
  const otherItem = createAgentQueueItem({ sessionId: other.id, prompt: "other queued" });

  const payload = getAgentWorkspacePayload(session.id);
  const projected = payload.queueBySession[session.id];
  const allItems = listAgentQueueItems();

  assert.deepEqual(new Set(projected.filter((item) => item.status === "queued").map((item) => item.id)), new Set(queuedIds));
  assert.deepEqual(projected.filter((item) => item.status === "running").map((item) => item.id), [running.id]);
  assert.equal(projected.filter((item) => item.status === "succeeded").length, 80);
  assert.equal(projected.every((item) => item.sessionId === session.id), true);
  assert.equal(payload.runSummaryBySession[session.id].queuedCount, 85);
  assert.equal(payload.runSummaryBySession[session.id].runningCount, 1);
  assert.deepEqual(new Set(allItems.filter((item) => item.status === "queued").map((item) => item.id)), new Set([...queuedIds, otherItem.id]));
  assert.equal(allItems.filter((item) => item.status === "succeeded").length, 80);
  for (const id of [running.id, queuedIds[0]]) {
    assert.ok(id);
    assert.equal(projected.some((item) => item.id === id), true);
    assert.equal(cancelAgentQueueItem(id), true);
    assert.equal(getAgentQueueItem(id)?.status, "canceled");
  }
});

test("a session at its running cap does not starve other sessions behind a long queue", () => {
  db.getDb().prepare("DELETE FROM agent_queue_items").run();
  const busy = createAgentSession({ title: "busy" });
  const first = createAgentQueueItem({ sessionId: busy.id, prompt: "busy running" });
  assert.equal(claimNextAgentQueueItem(limits)?.id, first.id);
  for (let index = 0; index < 25; index += 1) {
    const item = createAgentQueueItem({ sessionId: busy.id, prompt: `busy queued ${index}` });
    db.getDb().prepare("UPDATE agent_queue_items SET created_at = ? WHERE id = ?").run(index, item.id);
  }
  const other = createAgentSession({ title: "other" });
  const otherItem = createAgentQueueItem({ sessionId: other.id, prompt: "other" });
  assert.equal(claimNextAgentQueueItem(limits)?.id, otherItem.id);
  assert.equal(claimNextAgentQueueItem(limits), null);
});
