import assert from "node:assert/strict";
import { after, test } from "node:test";
import { falSetup, lookAgain, receiptOf, runFal, type FalSetup } from "./_falHarness.ts";

/** A finished request whose result has no image the lane can use: a paid result may be waiting, so it is parked and held, never settled as "no result". Runs in the credit lane (KIE) too. */

const setups: FalSetup[] = [];
after(async () => { for (const s of setups) { await s.fx.close(); await s.fake.close(); } });
async function setup() {
  const made = await falSetup();
  setups.push(made);
  return made;
}
const holdOf = (s: FalSetup, sess: ReturnType<FalSetup["session"]>) => s.fx.modules.ledger.findNodeHold(s.fx.core.db, sess.sessionId, sess.nodeId);

test("a finished request whose result holds no image is not a failure: it is parked and held, and the look-up finishes it once the result can be read", async () => {
  const s = await setup();
  const sess = s.session();
  s.fake.emptyImages = true;
  const { attempt } = await runFal(s.fx, sess, "fal-empty");
  assert.equal(attempt!.status, "accepted");
  assert.equal(attempt!.stage, "resume-pending");
  assert.equal(attempt!.reasonCode, "FAL_RESULT_NO_IMAGE");
  assert.equal(holdOf(s, sess)?.kind, "uncertain", "a paid result may be waiting at fal: the node is not released");
  assert.deepEqual([receiptOf(attempt!.id)?.status, receiptOf(attempt!.id)?.billableUnits], ["accepted", "1"]);
  s.fake.emptyImages = false;
  const looked = await lookAgain(s, attempt!.id);
  assert.equal(looked.attempt.status, "succeeded");
  assert.equal(s.fake.posts.length, 1, "a look-up never submits");
  assert.equal(holdOf(s, sess), null);
});

// The lane reads one shape (`images`); an unreadable raw body is settled by the port before it gets here, so what reaches the lane is an empty list, with or without billing facts.
for (const [name, billableUnits] of [["with billable units", "1"], ["without billable units", null]] as const) {
  test(`an empty image list ${name} is held for a look-up, never settled as "no result": the same request is not sent again meanwhile`, async () => {
    const s = await setup();
    const sess = s.session();
    s.fake.resultBody = { images: [] };
    s.fake.billableUnits = billableUnits;
    const { attempt } = await runFal(s.fx, sess, "fal-shape");
    assert.equal(attempt!.status, "accepted");
    assert.equal(attempt!.reasonCode, "FAL_RESULT_NO_IMAGE");
    assert.equal(holdOf(s, sess)?.kind, "uncertain");
    assert.equal(receiptOf(attempt!.id)?.billableUnits, billableUnits ?? undefined);
    const again = await runFal(s.fx, sess, "fal-shape-again");
    assert.equal(again.outcome.kind, "uncertain", "the same request is not sent again while a paid result may exist");
    assert.equal(s.fake.posts.length, 1);
  });
}
