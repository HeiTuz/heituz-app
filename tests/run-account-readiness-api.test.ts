import assert from "node:assert/strict";
import { after, beforeEach, it } from "node:test";
import {
  routeFixture, graph, probe, dispose, storedGrokLogin, getRunCore, ledgerRecoveryDone,
  getRunByJobRequestId, listAttempts, attemptCount, planRun, commitPlannedRun,
} from "./_runAccountReadinessFixture.ts";
import { FakeProvider, tinyPng } from "./_fakeProvider.ts";

after(dispose);
beforeEach(() => { probe.calls = 0; probe.starts = 0; probe.live = { status: "ready" }; });
const offline = (account: "chatgpt" | "grok") => ({ account, ready: false, reason: "login_required" });

for (const state of ["failed", "disabled"] as const) {
  it(`graph OAuth ${state}: dryRun exposes offline and submit creates no attempt or MPW dispatch`, async () => {
    const fixture = routeFixture(state);
    await ledgerRecoveryDone();
    const request = graph({ mpw: "codex" });
    const before = attemptCount();
    assert.equal(before, 0);
    const preview = await fixture.post({ ...request, dryRun: true });
    assert.equal(preview.status, 200);
    assert.deepEqual(preview.body.accounts, [offline("chatgpt")]);
    assert.deepEqual(preview.body.steps?.map((step) => step.lane.provider), ["mpw:codex", "oauth"]);
    const submitted = await fixture.post(request);
    assert.equal(submitted.status, 422);
    assert.equal(submitted.body.error?.code, "ACCOUNT_OFFLINE");
    assert.deepEqual(submitted.body.error?.details?.accounts, [offline("chatgpt")]);
    assert.equal(attemptCount(), before);
    assert.equal(getRunByJobRequestId(getRunCore().db, request.requestId), null);
    assert.equal(fixture.mpwCalls(), 0);
    assert.equal(probe.starts, 0);
    assert.equal(probe.calls, 0);
  });
}

it("graph Grok stored login still requires login when live status refuses it; MPW and image probe once", async () => {
  const fixture = routeFixture();
  storedGrokLogin();
  probe.live = { status: "offline", reason: "login_required" };
  const request = graph({ provider: "grok", mpw: "grok" });
  const before = attemptCount();
  assert.equal(before, 0);
  const preview = await fixture.post({ ...request, dryRun: true });
  assert.equal(preview.status, 200);
  assert.deepEqual(preview.body.accounts, [offline("grok")]);
  assert.deepEqual(preview.body.steps?.map((step) => step.lane.provider), ["mpw:grok", "grok"]);
  const submitted = await fixture.post(request);
  assert.equal(submitted.status, 422);
  assert.equal(submitted.body.error?.code, "ACCOUNT_OFFLINE");
  assert.deepEqual(submitted.body.error?.details?.accounts, [offline("grok")]);
  assert.equal(attemptCount(), before);
  assert.equal(getRunByJobRequestId(getRunCore().db, request.requestId), null);
  assert.equal(fixture.mpwCalls(), 0);
  assert.equal(probe.starts, 0);
  assert.equal(probe.calls, 1);
});

it("graph readiness changes preserve planHash and submit rechecks the account", async () => {
  const fixture = routeFixture();
  const request = graph({ mpw: "codex" });
  const ready = await fixture.post({ ...request, dryRun: true });
  assert.equal(ready.status, 200);
  assert.deepEqual(ready.body.accounts, [{ account: "chatgpt", ready: true }]);
  assert.ok(ready.body.planHash);
  fixture.ctx.oauthReadyState = "failed";
  const refused = await fixture.post({ ...request, expectedPlanHash: ready.body.planHash });
  assert.equal(refused.status, 422);
  assert.equal(refused.body.error?.code, "ACCOUNT_OFFLINE");
  const offlinePreview = await fixture.post({ ...request, dryRun: true });
  assert.equal(offlinePreview.status, 200);
  assert.deepEqual(offlinePreview.body.accounts, [offline("chatgpt")]);
  assert.equal(offlinePreview.body.planHash, ready.body.planHash);
  assert.equal(fixture.mpwCalls(), 0);
  assert.equal(probe.starts, 0);
});

it("graph includes both accounts when Grok MPW feeds an OAuth image", async () => {
  const fixture = routeFixture("disabled");
  probe.live = { status: "offline", reason: "login_required" };
  const result = await fixture.post({ ...graph({ mpw: "grok" }), dryRun: true });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.accounts?.sort((a, b) => a.account.localeCompare(b.account)), [offline("chatgpt"), offline("grok")]);
  assert.equal(probe.calls, 1);
});

for (const state of ["starting", undefined] as const) {
  it(`graph OAuth ${String(state)} is unknown and admitted`, async () => {
    const fixture = routeFixture();
    fixture.ctx.oauthReadyState = state;
    const request = graph();
    const preview = await fixture.post({ ...request, dryRun: true });
    assert.equal(preview.status, 200);
    assert.deepEqual(preview.body.accounts, [{ account: "chatgpt", ready: true, reason: "unknown" }]);
    const result = await fixture.post(request);
    assert.equal(result.status, 202);
    assert.ok(result.body.runId);
    assert.equal(probe.starts, 1);
  });
}

for (const live of [
  { status: "ready" }, { status: "offline" }, { status: "offline", reason: "network" },
  { status: "error", reason: "HTTP 429" }, { status: "no_image_model" },
] as const) {
  it(`graph Grok ${JSON.stringify(live)} remains admissible`, async () => {
    const fixture = routeFixture();
    probe.live = live;
    const request = graph({ provider: "grok" });
    const preview = await fixture.post({ ...request, dryRun: true });
    assert.equal(preview.status, 200);
    assert.deepEqual(preview.body.accounts, [live.status === "ready"
      ? { account: "grok", ready: true } : { account: "grok", ready: true, reason: "unknown" }]);
    assert.equal((await fixture.post(request)).status, 202);
    assert.equal(probe.starts, 1);
  });
}

it("Grok cache expires at ten seconds and is isolated by runtime context", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const first = routeFixture();
  const request = { ...graph({ provider: "grok" }), dryRun: true };
  assert.deepEqual((await first.post(request)).body.accounts, [{ account: "grok", ready: true }]);
  probe.live = { status: "offline", reason: "login_required" };
  t.mock.timers.tick(9_999);
  assert.deepEqual((await first.post(request)).body.accounts, [{ account: "grok", ready: true }]);
  assert.equal(probe.calls, 1);
  const second = routeFixture();
  assert.deepEqual((await second.post(request)).body.accounts, [offline("grok")]);
  assert.equal(probe.calls, 2);
  t.mock.timers.tick(1);
  const expired = await first.post(request);
  assert.deepEqual(expired.body.accounts, [offline("grok")]);
  assert.equal(probe.calls, 3);
});

it("an identical graph request replays the existing ledger even after logout", async () => {
  const fixture = routeFixture();
  const request = graph();
  const core = getRunCore();
  const planning = await planRun({ ctx: fixture.ctx, core, submission: request });
  assert.equal(planning.ok, true);
  if (!planning.ok) throw new Error("fixture plan rejected");
  const committed = commitPlannedRun(core, planning.planned, undefined, request.sessionId);
  assert.equal(committed.kind, "created");
  if (committed.kind !== "created") throw new Error("fixture ledger commit rejected");
  const before = listAttempts(core.db, { runId: committed.run.id }).length;
  assert.equal(before, 1);
  fixture.ctx.oauthReadyState = "failed";
  const repeated = await fixture.post(request);
  assert.equal(repeated.status, 200);
  assert.equal(repeated.body.deduplicated, true);
  assert.equal(repeated.body.runId, committed.run.id);
  assert.equal(listAttempts(core.db, { runId: committed.run.id }).length, before);
  assert.equal(probe.starts, 0);
});

it("a changed body under an existing request id gets the ledger's conflict, not an account refusal", async () => {
  const fixture = routeFixture();
  const request = graph();
  const core = getRunCore();
  const planning = await planRun({ ctx: fixture.ctx, core, submission: request });
  assert.equal(planning.ok, true);
  if (!planning.ok) throw new Error("fixture plan rejected");
  const committed = commitPlannedRun(core, planning.planned, undefined, request.sessionId);
  assert.equal(committed.kind, "created");
  if (committed.kind !== "created") throw new Error("fixture ledger commit rejected");
  const before = listAttempts(core.db, { runId: committed.run.id }).length;
  fixture.ctx.oauthReadyState = "failed";
  const changed = await fixture.post({ ...request, settings: { ...request.settings, quality: "high" } });
  assert.equal(changed.status, 409);
  assert.equal(changed.body.error.code, "REQUEST_ID_CONFLICT");
  assert.equal(listAttempts(core.db, { runId: committed.run.id }).length, before);
  assert.equal(probe.starts, 0);
});

it("non-subscription graph dryRun does not check either account", async () => {
  const fixture = routeFixture("disabled");
  probe.live = { status: "offline", reason: "login_required" };
  fixture.ctx.apiKey = "sk-fixture";
  fixture.ctx.hasApiKey = true;
  const result = await fixture.post({ ...graph({ provider: "api" }), dryRun: true });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.accounts, []);
  assert.equal(probe.calls, 0);
  assert.equal(probe.starts, 0);
});

const template = (requestId: string) => ({ requestId, template: { id: "basic-image", bindings: { prompt: `a quiet harbour ${requestId}`,
  provider: "grok", model: "grok-imagine-image", mpwEnabled: true, mpwEngine: "grok", mpwModel: "fixture-writer" } } });

it("template dryRun exposes the offline account and submit creates no attempt or MPW dispatch", async () => {
  const fixture = routeFixture();
  probe.live = { status: "offline", reason: "login_required" };
  const request = template("template-account-offline");
  const before = attemptCount();
  const preview = await fixture.post({ ...request, dryRun: true });
  assert.equal(preview.status, 200);
  assert.deepEqual(preview.body.accounts, [offline("grok")]);
  assert.deepEqual(preview.body.steps?.map((step) => step.lane.provider), ["mpw:grok", "grok"]);
  const submitted = await fixture.post({ ...request, expectedPlanHash: preview.body.planHash });
  assert.equal(submitted.status, 422);
  assert.equal(submitted.body.error?.code, "ACCOUNT_OFFLINE");
  assert.deepEqual(submitted.body.error?.details?.accounts, [offline("grok")]);
  assert.equal(attemptCount(), before);
  assert.equal(getRunByJobRequestId(getRunCore().db, request.requestId), null);
  assert.equal(fixture.mpwCalls(), 0);
  assert.equal(probe.starts, 0);
});

it("template with the MPW switch off still checks the image account", async () => {
  const fixture = routeFixture("failed");
  const request = { requestId: "template-account-oauth", template: { id: "basic-image", bindings: { prompt: "a quiet harbour oauth", provider: "oauth", model: "gpt-6-luna" } } };
  const preview = await fixture.post({ ...request, dryRun: true });
  assert.equal(preview.status, 200);
  assert.deepEqual(preview.body.accounts, [offline("chatgpt")]);
  assert.deepEqual(preview.body.steps?.map((step) => step.lane.provider), ["oauth"]);
  const submitted = await fixture.post(request);
  assert.equal(submitted.status, 422);
  assert.equal(submitted.body.error?.code, "ACCOUNT_OFFLINE");
  assert.equal(getRunByJobRequestId(getRunCore().db, request.requestId), null);
  assert.equal(probe.starts, 0);
});

it("an identical template request replays the existing ledger even after logout", async () => {
  const fixture = routeFixture();
  const request = template("template-account-replay");
  const accepted = await fixture.post(request);
  assert.equal(accepted.status, 202);
  assert.equal(probe.starts, 1);
  const core = getRunCore();
  const run = getRunByJobRequestId(core.db, request.requestId);
  assert.ok(run);
  const before = listAttempts(core.db, { runId: run.id }).length;
  probe.live = { status: "offline", reason: "login_required" };
  const calls = probe.calls;
  const repeated = await fixture.post(request);
  assert.equal(repeated.status, 200);
  assert.equal(repeated.body.deduplicated, true);
  assert.equal(repeated.body.runId, run.id);
  assert.equal(listAttempts(core.db, { runId: run.id }).length, before);
  assert.equal(probe.calls, calls);
  assert.equal(probe.starts, 1);
});

it("verified image reuse dryRun omits the offline subscription account", async () => {
  const fixture = routeFixture();
  const request = graph();
  const core = getRunCore();
  const planning = await planRun({ ctx: fixture.ctx, core, submission: request });
  if (!planning.ok) throw new Error("fixture plan rejected");
  const committed = commitPlannedRun(core, planning.planned, undefined, request.sessionId);
  if (committed.kind !== "created") throw new Error("fixture ledger commit rejected");
  const [attempt] = listAttempts(core.db, { runId: committed.run.id });
  assert.ok(attempt);
  const fake = new FakeProvider(await tinyPng());
  const result = await core.drive({ attemptId: attempt.id, driver: fake.driver("reuse readiness"),
    signal: new AbortController().signal, isCanceled: () => false, generatedDir: fixture.ctx.config.storage.generatedDir });
  assert.equal(result.state, "succeeded");
  assert.equal(fake.calls.length, 1);
  fixture.ctx.oauthReadyState = "failed";
  const preview = await fixture.post({ ...request, requestId: "reuse-account-exclusion", reuse: "if-same-input", dryRun: true });
  assert.equal(preview.status, 200);
  assert.deepEqual(preview.body.steps?.map((step) => step.disposition), ["reuse"]);
  assert.deepEqual(preview.body.accounts, []);
  assert.equal(probe.calls, 0);
  assert.equal(probe.starts, 0);
});
