import assert from "node:assert/strict";
import { chmodSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import { engineFixture, type EngineFixture } from "./_engineFixture.ts";
import { tinyPng } from "./_fakeProvider.ts";
import { KIE_MODEL } from "../lib/kie/schema.ts";
import { sha256Hex } from "../lib/atomicPublish.ts";
import { startKieLookup } from "../lib/engine/lookup.ts";
import { dismissHolds, restoreDismissal } from "../lib/engine/holdClosure.ts";
import { buildRunView } from "../lib/engine/runView.ts";

/**
 * A result that turns up after the user dismissed the request (a KIE task that was accepted and is only waiting to be looked up again).
 * The dismissal is a record, not a cancel: the free GET lookup still brings the paid result back, the attempt settles through its normal
 * path, the dismissal stays on record, and nothing is ever sent to the provider again.
 */

const fixtures: EngineFixture[] = [];
after(async () => { for (const fx of fixtures) { try { chmodSync(fx.generatedDir, 0o700); } catch { /* removed */ } await fx.close(); } });

async function setup() {
  const png = await tinyPng();
  // The gate opens at the first status lookup. The attempt is recorded as accepted before the executor asks for the status, so when it opens the task is accepted and nothing is waited for by the clock.
  let openGate!: () => void;
  const fake = { creates: 0, ready: false, firstLookup: new Promise<void>((resolve) => { openGate = resolve; }) };
  const json = (data: unknown) => new Response(JSON.stringify({ code: 200, data }), { headers: { "content-type": "application/json" } });
  const kieFetch = (async (url: string | URL) => {
    if (String(url).endsWith("/createTask")) { fake.creates++; return json({ taskId: "task-1" }); }
    openGate();
    return fake.ready
      ? json({ taskId: "task-1", state: "success", resultJson: JSON.stringify({ resultUrls: ["https://fixture.invalid/a.png"] }) })
      : json({ taskId: "task-1", state: "generating" });
  }) as typeof fetch;
  const fx = await engineFixture({ context: { kieApiKey: "kie-fixture", kiePollDelayMs: 5, kieFetch, kieDownloadImage: async () => new Uint8Array(png) } });
  fixtures.push(fx);
  await writeFile(join(fx.dir, "recovery"), "not a directory");
  return { fx, fake };
}

function fakeRes() {
  const res = { headersSent: false, writableEnded: false, statusCode: 0, body: undefined as unknown,
    status(code: number) { res.statusCode = code; return res; },
    json(value: unknown) { res.body = value; res.writableEnded = true; res.headersSent = true; return res; },
    setHeader() { return res; }, writeHead() { return res; }, write() { return true; }, end() { res.writableEnded = true; return res; } };
  return res;
}

test("a dismissed parked KIE attempt still gets its paid result from the free lookup; the dismissal stays and createTask is never sent again", async () => {
  const { fx, fake } = await setup();
  const sess = fx.session();
  const outcome = await fx.modules.submit.submitNodeRun({ ctx: fx.ctx, core: fx.core, requestId: "kie-late",
    body: { prompt: "a blue square", provider: "kie", model: KIE_MODEL, size: "1024x1024", format: "png", async: true },
    graph: { sessionId: sess.sessionId, graphVersion: sess.graphVersion, targets: [sess.nodeId], mode: "node" } });
  assert.equal(outcome.kind, "created");
  const created = outcome as Extract<typeof outcome, { kind: "created" }>;
  const { launchNodeRun } = await import("../lib/engine/launch.ts");
  const done = launchNodeRun({ ctx: fx.ctx, core: fx.core, run: created.run, attempt: created.attempt!, step: created.step, rawPrompt: "a blue square",
    res: fakeRes() as never, mode: { async: true, stream: false }, startedAt: Date.now(), accepted: { requestId: "kie-late" } });
  const id = created.attempt!.id;
  const attempt = () => fx.modules.ledger.getAttempt(fx.core.db, id)!;
  await fake.firstLookup;
  assert.equal(attempt().status, "accepted", "the status is only asked for once the task was accepted");
  fx.modules.inflight.abortJob("kie-late");
  await done;
  assert.deepEqual([attempt().status, attempt().stage], ["accepted", "resume-pending"], "parked for a lookup");
  const hold = () => fx.modules.ledger.findNodeHold(fx.core.db, sess.sessionId, sess.nodeId);
  assert.equal(hold()?.kind, "uncertain");

  const before = fx.core.db.prepare("SELECT * FROM attempts WHERE id = ?").get(id);
  const result = dismissHolds(fx.core.db, { attemptIds: [id], origin: "node" });
  assert.deepEqual(result.dismissed, [id]);
  assert.deepEqual(fx.core.db.prepare("SELECT * FROM attempts WHERE id = ?").get(id), before, "the attempt was not touched");
  assert.equal(hold(), null, "the node is free");

  fake.ready = true;
  const reconciled = await fx.core.reconcile(id);
  assert.equal(reconciled?.action, "needs-lookup");
  assert.ok(fx.core.beginLookup(id));
  assert.equal(hold()?.kind, "in-progress", "the lookup is work in progress: the node is busy while it runs, dismissed or not");
  await startKieLookup(fx.ctx, fx.core, "kie-late", id);

  const settled = attempt();
  assert.equal(settled.status, "succeeded");
  assert.equal(sha256Hex(await readFile(join(fx.generatedDir, settled.resultFilename!))), settled.resultSha256, "the paid result is in the library, byte for byte");
  assert.equal(fake.creates, 1, "no createTask was sent again");
  assert.equal(hold(), null);
  assert.equal(fx.core.db.prepare("SELECT count(*) FROM hold_dismissals WHERE attempt_id = ? AND revoked_at IS NULL").pluck().get(id), 1, "the record of the decision stays");
  const view = buildRunView(fx.core.db, created.run.id)!;
  assert.deepEqual([view.steps[0]!.attempts[0]!.state, typeof view.steps[0]!.attempts[0]!.dismissedAt], ["succeeded", "number"]);
  const restored = restoreDismissal(fx.core.db, result.decisionId!);
  assert.deepEqual([restored.restored, restored.holds], [[id], []], "undoing it after the result arrived brings back nothing to check");
});
