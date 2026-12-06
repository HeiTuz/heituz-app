import assert from "node:assert/strict";
import { after, test } from "node:test";
import { config } from "../config.ts";
import { falSetup, receiptOf, runFal, type FalSetup } from "./_falHarness.ts";

/** The guard against paying for the same refused request again and again: it runs in the credit lane (KIE) too, so it is pinned here on the in-memory queue. */

const setups: FalSetup[] = [];
after(async () => { for (const s of setups) { await s.fx.close(); await s.fake.close(); } });
async function setup() {
  const made = await falSetup();
  setups.push(made);
  return made;
}
const holdOf = (s: FalSetup, sess: ReturnType<FalSetup["session"]>) => s.fx.modules.ledger.findNodeHold(s.fx.core.db, sess.sessionId, sess.nodeId);

/** One request, tried again and again: each try that fal ends in a possibly charged failure counts, and the limit stops the next. */
for (const row of [{ errorType: "bad_request", code: "FAL_INPUT_REJECTED" }, { errorType: "content_policy_violation", code: "FAL_CONTENT_POLICY" }, { errorType: "client_cancelled", code: "FAL_CANCELED_BY_REQUEST" }]) {
  test(`the same request that ended with ${row.errorType} ${config.fal.chargeableFailureLimit} times is not sent again; a changed request, or one outside the window, is`, async () => {
    const s = await setup();
    const sess = s.session();
    s.fake.failure = { errorType: row.errorType, error: "no" };
    for (let n = 1; n <= config.fal.chargeableFailureLimit; n++) {
      const { attempt } = await runFal(s.fx, sess, `fal-repeat-${row.errorType}-${n}`);
      assert.equal(attempt!.reasonCode, row.code);
    }
    assert.equal(s.fake.posts.length, config.fal.chargeableFailureLimit);

    const blocked = await runFal(s.fx, sess, `fal-repeat-${row.errorType}-blocked`);
    assert.equal(blocked.attempt!.status, "failed");
    assert.equal(blocked.attempt!.reasonCode, "FAL_REPEATED_CHARGEABLE_FAILURE");
    assert.equal(holdOf(s, sess), null, "nothing was sent, so nothing is in doubt");
    assert.equal(s.fake.posts.length, config.fal.chargeableFailureLimit, "no POST for the blocked try");
    assert.equal(receiptOf(blocked.attempt!.id), null, "and no receipt: it never reached the queue");

    const changed = await runFal(s.fx, sess, `fal-repeat-${row.errorType}-changed`, { prompt: "a red circle" });
    assert.equal(changed.attempt!.reasonCode, row.code, "a different prompt is a different request: it is sent");
    assert.equal(s.fake.posts.length, config.fal.chargeableFailureLimit + 1);

    s.clock.now += config.fal.chargeableFailureWindowMs + 1000;
    const later = await runFal(s.fx, sess, `fal-repeat-${row.errorType}-later`);
    assert.equal(later.attempt!.reasonCode, row.code, "outside the window it is sent again");
    assert.equal(s.fake.posts.length, config.fal.chargeableFailureLimit + 2);
  });
}

test("failures that cost nothing never count: a server-side failure can be tried again without limit", async () => {
  const s = await setup();
  const sess = s.session();
  s.fake.failure = { errorType: "runner_server_error", error: "boom" };
  const tries = config.fal.chargeableFailureLimit + 2;
  for (let n = 0; n < tries; n++) assert.equal((await runFal(s.fx, sess, `fal-free-${n}`)).attempt!.reasonCode, "FAL_TASK_FAILED");
  assert.equal(s.fake.posts.length, tries);
});
