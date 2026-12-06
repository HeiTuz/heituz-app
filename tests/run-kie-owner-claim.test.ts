import assert from "node:assert/strict";
import { after, test } from "node:test";
import { engineFixture, type EngineFixture } from "./_engineFixture.ts";
import { createDbKieTaskStore } from "../lib/kie/dbTaskStore.ts";
import { claimKieRecovery, releaseKieOwner } from "../lib/kie/recoveryStore.ts";
import { ownProcessStartTime } from "../lib/engine/processIdentity.ts";
import type { KieReceipt } from "../lib/kie/taskStore.ts";

/**
 * A KIE receipt names the process working on it. A pid alone is no identity: the OS recycles pids, so a dead app's
 * receipt would look owned by whatever process got that pid next, and could never be claimed for a lookup. The
 * receipt records the owner's start time too, and the claim judges "still running" the way the ledger does.
 */

const fixtures: EngineFixture[] = [];
after(async () => { for (const fx of fixtures) await fx.close(); });

async function reserve(requestId: string, owner: Partial<Pick<KieReceipt, "ownerPid" | "ownerStartedAt">>): Promise<void> {
  const fx = await engineFixture();
  fixtures.push(fx);
  const receipt: KieReceipt = { requestId, fingerprint: "fp", status: "accepted", taskId: "task-1", ...owner };
  assert.equal(await createDbKieTaskStore().reserve(receipt), true);
}

test("a live pid with a different start time is a recycled pid: the receipt is claimed", async () => {
  await reserve("claim-recycled", { ownerPid: process.pid, ownerStartedAt: Date.now() - 24 * 3600 * 1000 });
  const claimed = await claimKieRecovery("claim-recycled");
  assert.ok(claimed, "the process that wrote the receipt is gone; its pid belongs to someone else now");
  assert.equal(claimed.ownerPid, process.pid);
  assert.equal(claimed.ownerStartedAt, ownProcessStartTime(), "the claimer records its own identity");
});

test("the owner itself (same pid, same start time) is never taken over", async () => {
  await reserve("claim-live", { ownerPid: process.pid, ownerStartedAt: ownProcessStartTime()! });
  assert.equal(await claimKieRecovery("claim-live"), null);
});

test("a receipt from before start times were recorded falls back to the pid: a live pid is left alone, a dead one is claimed", async () => {
  await reserve("claim-legacy-live", { ownerPid: process.pid });
  assert.equal(await claimKieRecovery("claim-legacy-live"), null);
  await reserve("claim-legacy-dead", { ownerPid: 2 ** 22 - 3 });
  assert.ok(await claimKieRecovery("claim-legacy-dead"));
});

test("releasing the owner clears the pid and the start time, and the receipt can be claimed again", async () => {
  await reserve("claim-release", { ownerPid: process.pid, ownerStartedAt: ownProcessStartTime()! });
  await releaseKieOwner("claim-release");
  const receipt = await createDbKieTaskStore().read("claim-release");
  assert.equal(receipt?.ownerPid, 0);
  assert.equal(receipt?.ownerStartedAt, undefined);
  assert.ok(await claimKieRecovery("claim-release"));
});
