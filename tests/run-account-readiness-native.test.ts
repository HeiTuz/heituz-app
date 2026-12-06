/**
 * The native GPT OAuth transport serves requests straight from the local session
 * file (server.ts sets `oauthReadyState = "ready"` for it unconditionally), so
 * account admission must look at the session file too: an empty IMGGEN2_CONFIG_DIR
 * means no readable session, i.e. ChatGPT is not connected even though the ready
 * flag says so. Reuses the existing run-account-readiness fixture untouched with
 * a native-transport context of its own.
 */
import assert from "node:assert/strict";
import { after, it } from "node:test";
import {
  routeFixture, graph, probe, dispose, getRunCore, ledgerRecoveryDone,
  getRunByJobRequestId, attemptCount, planRun, commitPlannedRun,
} from "./_runAccountReadinessFixture.ts";

after(dispose);

it("native transport with an empty config dir: dryRun reports chatgpt login_required and submit refuses with 422", async () => {
  const fixture = routeFixture("ready");
  fixture.ctx.oauthTransport = "native";
  await ledgerRecoveryDone();
  const request = graph({ mpw: "codex" });
  const before = attemptCount();
  assert.equal(before, 0);

  const preview = await fixture.post({ ...request, dryRun: true });
  assert.equal(preview.status, 200);
  assert.deepEqual(preview.body.accounts, [{ account: "chatgpt", ready: false, reason: "login_required" }]);

  const submitted = await fixture.post(request);
  assert.equal(submitted.status, 422);
  assert.equal(submitted.body.error?.code, "ACCOUNT_OFFLINE");
  assert.deepEqual(submitted.body.error?.details?.accounts, [{ account: "chatgpt", ready: false, reason: "login_required" }]);
  assert.equal(attemptCount(), before);
  assert.equal(getRunByJobRequestId(getRunCore().db, request.requestId), null);
  assert.equal(fixture.mpwCalls(), 0);
  assert.equal(probe.starts, 0);
});

it("a request id already in the ledger replays it without an account check", async () => {
  const fixture = routeFixture("ready");
  fixture.ctx.oauthTransport = "native";
  // An MPW Codex step uses the ChatGPT account, so an account check here would refuse with 422.
  const request = graph({ mpw: "codex" });
  // Commit a run for this request id directly: the ledger, not the account check, owns a repeat.
  const planning = await planRun({ ctx: fixture.ctx, core: getRunCore(), submission: request });
  assert.equal(planning.ok, true);
  if (!planning.ok) throw new Error("fixture plan rejected");
  const committed = commitPlannedRun(getRunCore(), planning.planned, undefined, request.sessionId);
  assert.equal(committed.kind, "created");

  const repeated = await fixture.post(request);
  assert.equal(repeated.status, 200);
  assert.equal(repeated.body.deduplicated, true);
  assert.equal(repeated.body.runId, committed.run.id);
  assert.equal(probe.starts, 0);
});
