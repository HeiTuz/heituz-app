import assert from "node:assert/strict";
import { after, test } from "node:test";
import { falSetup, lookAgain, receiptOf, runFal, attemptOf, type FalSetup } from "./_falHarness.ts";
import { config } from "../config.ts";
import { downloadGrokImageUrl } from "../lib/grokImageDownload.ts";

/**
 * fal keeps a result for a while and no longer. A look-up of an accepted request cannot go on for ever: when the file or the
 * record is gone for good the attempt ends unknown (the result was produced and may have been charged) and is no longer offered
 * for another look-up. Until then a missing file is only "not yet": the attempt stays parked.
 */

const setups: FalSetup[] = [];
after(async () => { for (const s of setups) { await s.fx.close(); await s.fake.close(); } });
/** Status, result and cancel asks made of the queue so far (a submission and a file download are not counted). */
const asked = (s: FalSetup): number => [...s.fake.requests.values()].reduce((n, request) => n + request.polls + request.resultCalls + request.cancelCalls, 0);
async function setup() {
  const made = await falSetup();
  setups.push(made);
  return made;
}

const LIFECYCLE_MS = config.fal.objectLifecycleSeconds * 1000;
const GRACE_MS = config.fal.expiryGraceMs;
const RECORD_MS = config.fal.recordRetentionMs;

test("a result file that is gone is only 'not yet' until its lifecycle and the grace after it have passed; then unknown, and final", async () => {
  const s = await setup();
  const sess = s.session();
  s.fake.fileStatus = 404;
  const start = s.clock.now;
  const { attempt } = await runFal(s.fx, sess, "fal-expiry-file");
  assert.equal(attempt!.status, "accepted");
  assert.equal(attempt!.reasonCode, "FAL_DOWNLOAD_FAILED");
  assert.equal(receiptOf(attempt!.id)?.firstCompletedAt, start);

  s.clock.now = start + LIFECYCLE_MS + GRACE_MS - 1000;
  const early = await lookAgain(s, attempt!.id);
  assert.equal(early.started, true);
  assert.equal(early.attempt.status, "accepted", "inside the window the file may still come back");
  assert.equal(early.attempt.reasonCode, "FAL_DOWNLOAD_FAILED");

  s.clock.now = start + LIFECYCLE_MS + GRACE_MS + 1000;
  const late = await lookAgain(s, attempt!.id);
  assert.equal(late.started, true);
  assert.equal(late.attempt.status, "unknown");
  assert.equal(late.attempt.reasonCode, "FAL_RESULT_EXPIRED");

  const before = asked(s);
  const again = await lookAgain(s, attempt!.id);
  assert.equal(again.result?.action, "still-unknown");
  assert.equal(again.started, false, "an expired attempt is not offered for another look-up");
  assert.equal(s.fx.core.beginLookup(attempt!.id), false);
  assert.equal(asked(s), before, "and nobody asked fal again");
  assert.equal(s.fake.posts.length, 1);
  assert.equal(s.fx.modules.ledger.findNodeHold(s.fx.core.db, sess.sessionId, sess.nodeId)?.kind, "uncertain", "it stays a doubt the user decides over");
});

test("a result record that fal no longer keeps (30 days) ends unknown the same way, for 404 and for 410", async () => {
  for (const status of [404, 410]) {
    const s = await setup();
    const start = s.clock.now;
    s.fake.statusHttp = { status, times: 99 };
    const { attempt } = await runFal(s.fx, s.session(), `fal-expiry-record-${status}`);
    assert.equal(attempt!.status, "accepted");
    assert.equal(attempt!.reasonCode, "FAL_TASK_NOT_FOUND");

    s.clock.now = start + RECORD_MS - 1000;
    assert.equal((await lookAgain(s, attempt!.id)).attempt.status, "accepted", `HTTP ${status} inside the window`);

    s.clock.now = start + RECORD_MS + 1000;
    const late = await lookAgain(s, attempt!.id);
    assert.equal(late.attempt.status, "unknown", `HTTP ${status} after the window`);
    assert.equal(late.attempt.reasonCode, "FAL_RESULT_RECORD_EXPIRED");
    assert.equal(s.fx.core.beginLookup(attempt!.id), false);
  }
});

test("a file that is merely slow to come back is never called expired: a 500 from the file host stays parked however late", async () => {
  const s = await setup();
  const start = s.clock.now;
  s.fake.fileStatus = 500;
  const { attempt } = await runFal(s.fx, s.session(), "fal-expiry-500");
  s.clock.now = start + LIFECYCLE_MS * 3;
  const late = await lookAgain(s, attempt!.id);
  assert.equal(late.attempt.status, "accepted");
  assert.equal(late.attempt.reasonCode, "FAL_DOWNLOAD_FAILED", "only a missing file can be an expired one");
  assert.equal(attemptOf(s.fx, attempt!.id).status, "accepted");
});

test("the lane's real downloader (not the test's) reports a missing file as the file host's 404, so expiry is reachable in production", async () => {
  // downloadGrokImageUrl is the downloader a production build uses. It refuses loopback, so it is pointed at the fake as a trusted origin;
  // everything else, including the shape of its error for a 404 (status 502, "HTTP 404" in the message), is its own.
  const s = await falSetup({ context: { falDownloadImage: async (url, signal) => {
    const file = await downloadGrokImageUrl(url, signal, 30_000, { trustedProxyOrigin: new URL(url).origin });
    return { bytes: new Uint8Array(file.buffer), contentType: file.mime };
  } } });
  setups.push(s);
  const start = s.clock.now;
  s.fake.fileStatus = 404;
  const { attempt } = await runFal(s.fx, s.session(), "fal-expiry-default-downloader");
  assert.equal(attempt!.status, "accepted");
  assert.equal(attempt!.reasonCode, "FAL_DOWNLOAD_FAILED");

  s.clock.now = start + LIFECYCLE_MS + GRACE_MS - 1000;
  assert.equal((await lookAgain(s, attempt!.id)).attempt.status, "accepted", "inside the window it is only 'not yet'");

  s.clock.now = start + LIFECYCLE_MS + GRACE_MS + 1000;
  const late = await lookAgain(s, attempt!.id);
  assert.equal(late.attempt.status, "unknown");
  assert.equal(late.attempt.reasonCode, "FAL_RESULT_EXPIRED");
  assert.equal(s.fx.core.beginLookup(attempt!.id), false, "and it is no longer offered for a look-up");
});
