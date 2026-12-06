import assert from "node:assert/strict";
import { after, beforeEach, it } from "node:test";
import {
  routeFixture, graph, probe, dispose, storedGrokLogin, getRunCore, ledgerRecoveryDone,
  getRunByJobRequestId, listAttempts, attemptCount,
} from "./_runAccountReadinessFixture.ts";

// A request id already in the ledger is answered from the ledger before the plan is rebuilt: a login that is gone or a graph
// that moved on since must not turn a repeat of an accepted request into a refusal, nor into a second charge.

const sessions = await import("../lib/sessionStore.js");
const { clearGrokCredentials } = await import("../lib/xaiCredentialStore.js");
const grokDir = process.env.IMGGEN2_CONFIG_DIR;

after(dispose);
beforeEach(() => { probe.calls = 0; probe.starts = 0; probe.live = { status: "ready" }; });

async function accepted(provider: "grok" | "oauth") {
  const fixture = routeFixture();
  await ledgerRecoveryDone();
  if (provider === "grok") storedGrokLogin();
  const request = graph({ provider });
  const first = await fixture.post(request);
  assert.equal(first.status, 202);
  const core = getRunCore();
  const run = getRunByJobRequestId(core.db, request.requestId);
  assert.ok(run);
  return { fixture, request, core, run, attempts: listAttempts(core.db, { runId: run.id }).length };
}

it("a Grok request accepted before logout is answered from the ledger when it is sent again, with no new attempt", async () => {
  const { fixture, request, core, run, attempts } = await accepted("grok");
  assert.equal(attempts, 1);
  const starts = probe.starts;
  const total = attemptCount();
  clearGrokCredentials(grokDir);
  const repeated = await fixture.post(request);
  assert.equal(repeated.status, 200);
  assert.equal(repeated.body.deduplicated, true);
  assert.equal(repeated.body.runId, run.id);
  assert.equal(listAttempts(core.db, { runId: run.id }).length, attempts);
  assert.equal(attemptCount(), total);
  assert.equal(probe.starts, starts);
});

it("a changed body under that request id gets the ledger's conflict after logout, not the login error", async () => {
  const { fixture, request, run, attempts, core } = await accepted("grok");
  clearGrokCredentials(grokDir);
  const changed = await fixture.post({ ...request, settings: { ...request.settings, quality: "high" } });
  assert.equal(changed.status, 409);
  assert.equal(changed.body.error?.code, "REQUEST_ID_CONFLICT");
  assert.equal(listAttempts(core.db, { runId: run.id }).length, attempts);
});

it("a request accepted before the graph moved on is answered from the ledger, not refused as stale", async () => {
  const { fixture, request, core, run, attempts } = await accepted("oauth");
  const moved = sessions.saveGraph(request.sessionId, { expectedVersion: request.graphVersion, nodes: [], edges: [] });
  assert.ok("graphVersion" in moved);
  const repeated = await fixture.post(request);
  assert.equal(repeated.status, 200);
  assert.equal(repeated.body.deduplicated, true);
  assert.equal(repeated.body.runId, run.id);
  assert.equal(listAttempts(core.db, { runId: run.id }).length, attempts);
});

it("a dryRun under an accepted request id is planned, never answered from the ledger", async () => {
  const { fixture, request, core, run, attempts } = await accepted("oauth");
  const preview = await fixture.post({ ...request, dryRun: true });
  assert.equal(preview.body.deduplicated, undefined);
  assert.equal(preview.body.runId, undefined);
  assert.equal(listAttempts(core.db, { runId: run.id }).length, attempts);
});
