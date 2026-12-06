import assert from "node:assert/strict";
import test from "node:test";
import Database from "better-sqlite3";
import { RUN_PLAN_SCHEMA_ID, type AttemptState, type RunPlan } from "../shared/run/index.ts";
import { createRun, getAttempt, getRun, listAttempts, transitionAttempt } from "../lib/engine/ledger.ts";
import {
  batchOfAttempt, beginBatch, BATCH_SHORT_CODE, getBatch, LedgerBatchError, openBatch, settleBatch, settleBatchShort, type BatchOutcome,
} from "../lib/engine/ledgerBatch.ts";
import { migrateRunLedger } from "../lib/engine/schema.ts";

function openDb(): Database.Database {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  db.exec("CREATE TABLE _meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  migrateRunLedger(db);
  return db;
}

const plan: RunPlan = { schema: RUN_PLAN_SCHEMA_ID, source: "direct", sessionId: "s1", graphVersion: null, mode: "node", targets: [],
  spendCap: null, upstreamReuse: null, unchanged: [], summary: { run: 0, reuse: 0, unchanged: 0, estimate: { byUnit: {}, spend: 0, unavailableSteps: 0 } },
  steps: [] };
const reuse = { policy: "never" as const, candidate: null, applied: false };

/** One run with k steps, one planned attempt each: what a same-prompt `n: k` call stands for. */
function seedRun(db: Database.Database, runId: string, k: number): string[] {
  const ids = Array.from({ length: k }, (_, index) => `${runId}_a${index}`);
  createRun(db, {
    runId, requestId: `req_${runId}`, plan, fingerprint: `fp_${runId}`,
    steps: ids.map((_, index) => ({ id: `${runId}_s${index}`, ordinal: index, nodeId: `n${index}`, nodeType: "image.generate", typeVersion: 1,
      inputHash: `ih_${runId}_${index}`, requestHash: `rh_${runId}`, reuse })),
    attempts: ids.map((id, index) => ({ id, stepId: `${runId}_s${index}`, number: 1, supersedes: null, provider: "xai", model: "m", renderer: null,
      billing: "credits", supportsReconcile: false, requestHash: `rh_${runId}`, inputHash: `ih_${runId}_${index}`, requestSnapshot: { prompt: "p", n: k },
      outputNodeId: `out_${runId}_${index}`, ownerPid: process.pid, ownerInstance: "inst" })),
  });
  return ids;
}

function sentBatch(db: Database.Database, k: number, runId = "run1") {
  const ids = seedRun(db, runId, k);
  const batch = openBatch(db, { attemptIds: ids });
  beginBatch(db, batch.id);
  return { ids, batch };
}

const image = (index: number) => ({ resultFilename: `img_${index}.png`, resultSha256: `sha_${index}`, resultBytes: 100 + index });
const states = (db: Database.Database, ids: readonly string[]): AttemptState[] => ids.map((id) => getAttempt(db, id)!.status);
const count = (list: readonly AttemptState[], state: AttemptState) => list.filter((entry) => entry === state).length;

test("a batch links its attempts in order and begins them together", () => {
  const db = openDb();
  const ids = seedRun(db, "run1", 3);
  const batch = openBatch(db, { attemptIds: ids });
  assert.deepEqual(batch.attemptIds, ids);
  assert.equal(batch.size, 3);
  assert.equal(batchOfAttempt(db, ids[1]!)?.id, batch.id);
  assert.equal(getBatch(db, batch.id)?.runId, "run1");
  assert.deepEqual(states(db, ids), ["planned", "planned", "planned"]);
  const begun = beginBatch(db, batch.id);
  assert.equal(begun.length, 3);
  assert.deepEqual(states(db, ids), ["submitting", "submitting", "submitting"]);
  assert.ok(ids.every((id) => getAttempt(db, id)!.submittedAt !== null), "the submitting stamp is committed before the request goes out");
});

test("k = 3 and three images: 3 succeeded", () => {
  const db = openDb();
  const { ids, batch } = sentBatch(db, 3);
  const settled = settleBatch(db, batch.id, { kind: "images", images: [image(0), image(1), image(2)] });
  const list = states(db, ids);
  assert.equal(count(list, "succeeded"), 3);
  assert.equal(count(list, "failed") + count(list, "unknown"), 0);
  assert.deepEqual(settled.map((attempt) => attempt.resultFilename), ["img_0.png", "img_1.png", "img_2.png"], "the i-th image belongs to the i-th attempt");
  assert.equal(getRun(db, "run1")!.status, "succeeded");
});

test("k = 3 and two images: the first 2 succeed, the last fails with BATCH_SHORT", () => {
  const db = openDb();
  const { ids, batch } = sentBatch(db, 3);
  settleBatch(db, batch.id, { kind: "images", images: [image(0), image(1)] });
  const list = states(db, ids);
  assert.equal(count(list, "succeeded"), 2);
  assert.equal(count(list, "failed"), 1);
  assert.equal(count(list, "unknown"), 0, "a short answer is a definite answer");
  assert.deepEqual(list, ["succeeded", "succeeded", "failed"]);
  assert.equal(getAttempt(db, ids[2]!)!.reasonCode, BATCH_SHORT_CODE);
  assert.equal(getAttempt(db, ids[2]!)!.resultSha256, null);
  assert.equal(getRun(db, "run1")!.status, "failed", "the worst settled outcome of the run wins");
});

test("k = 3 and an answer with no images: all 3 fail with BATCH_SHORT", () => {
  const db = openDb();
  const { ids, batch } = sentBatch(db, 3);
  settleBatch(db, batch.id, { kind: "images", images: [] });
  assert.equal(count(states(db, ids), "failed"), 3);
  assert.ok(ids.every((id) => getAttempt(db, id)!.reasonCode === BATCH_SHORT_CODE));
});

test("an ambiguous end: all 3 are unknown, none is called failed", () => {
  const db = openDb();
  const { ids, batch } = sentBatch(db, 3);
  settleBatch(db, batch.id, { kind: "ambiguous", code: "UPSTREAM_CONNECTION_LOST", reason: "The connection dropped after the request was sent" });
  const list = states(db, ids);
  assert.equal(count(list, "unknown"), 3);
  assert.equal(count(list, "failed") + count(list, "succeeded"), 0);
  assert.ok(ids.every((id) => getAttempt(db, id)!.reasonCode === "UPSTREAM_CONNECTION_LOST"));
  assert.equal(getRun(db, "run1")!.status, "unknown");
});

test("a 4xx rejection: all 3 fail", () => {
  const db = openDb();
  const { ids, batch } = sentBatch(db, 3);
  settleBatch(db, batch.id, { kind: "rejected", status: 400, code: "UPSTREAM_REJECTED", reason: "n is not supported" });
  const list = states(db, ids);
  assert.equal(count(list, "failed"), 3);
  assert.equal(count(list, "unknown") + count(list, "succeeded"), 0);
  assert.ok(ids.every((id) => getAttempt(db, id)!.reasonCode === "UPSTREAM_REJECTED"));
});

test("a rejection that is not a 4xx, or an outcome the rules do not cover, writes nothing", () => {
  const db = openDb();
  const { ids, batch } = sentBatch(db, 3);
  const refused: BatchOutcome[] = [
    { kind: "rejected", status: 502, code: "X", reason: "gateway" },
    { kind: "images", images: [image(0), image(1), image(2), image(3)] },
    { kind: "images", images: [{ resultFilename: "a.png", resultSha256: null }] },
  ];
  for (const outcome of refused) {
    assert.throws(() => settleBatch(db, batch.id, outcome), (error) => error instanceof LedgerBatchError && error.code === "BATCH_INVALID");
  }
  assert.deepEqual(states(db, ids), ["submitting", "submitting", "submitting"]);
  settleBatch(db, batch.id, { kind: "ambiguous", code: "BATCH_RESPONSE_INVALID", reason: "The response could not be settled" });
  assert.deepEqual(states(db, ids), ["unknown", "unknown", "unknown"], "after BATCH_INVALID the caller settles the same batch as ambiguous");
});

test("settling accepted attempts works like settling submitting ones", () => {
  const db = openDb();
  const { ids, batch } = sentBatch(db, 2);
  for (const attemptId of ids) transitionAttempt(db, { attemptId, from: "submitting", to: "accepted" });
  settleBatch(db, batch.id, { kind: "images", images: [image(0), image(1)] });
  assert.deepEqual(states(db, ids), ["succeeded", "succeeded"]);
});

test("a schema 6 database gains the two batch tables on upgrade", () => {
  const db = openDb();
  db.exec("DROP TABLE attempt_batch_members; DROP TABLE attempt_batches");
  db.prepare("UPDATE _meta SET value = '6' WHERE key = 'run_ledger_schema'").run();
  migrateRunLedger(db);
  const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").pluck().all() as string[];
  assert.ok(names.includes("attempt_batches") && names.includes("attempt_batch_members"));
  assert.equal(db.prepare("SELECT value FROM _meta WHERE key = 'run_ledger_schema'").pluck().get(), "8");
});

test("settling is compare-and-set: a second settle, or an attempt moved by someone else, is left alone", () => {
  const db = openDb();
  const { ids, batch } = sentBatch(db, 3);
  transitionAttempt(db, { attemptId: ids[0]!, from: "submitting", to: "unknown", patch: { reasonCode: "ENGINE_RESTARTED" } });
  const settled = settleBatch(db, batch.id, { kind: "images", images: [image(0), image(1), image(2)] });
  assert.deepEqual(states(db, ids), ["unknown", "succeeded", "succeeded"], "the attempt already in doubt keeps its state");
  assert.equal(settled[0]!.resultSha256, null, "the skipped attempt shows in the returned list: image 0 was not stored on it");
  assert.equal(settled[1]!.resultSha256, "sha_1");
  settleBatch(db, batch.id, { kind: "rejected", status: 400, code: "X", reason: "again" });
  assert.deepEqual(states(db, ids), ["unknown", "succeeded", "succeeded"]);
});

test("beginBatch is all or none, and linking refuses what a batch cannot hold", () => {
  const db = openDb();
  const ids = seedRun(db, "run1", 3);
  const batch = openBatch(db, { attemptIds: ids });
  transitionAttempt(db, { attemptId: ids[2]!, from: "planned", to: "canceled", patch: { reasonCode: "RUN_CANCELED" } });
  assert.throws(() => beginBatch(db, batch.id), (error) => error instanceof LedgerBatchError && error.code === "BATCH_NOT_PLANNED");
  assert.deepEqual(states(db, ids), ["planned", "planned", "canceled"], "nothing was marked submitting");

  const other = seedRun(db, "run2", 2);
  const refuse = (attemptIds: readonly string[], code: LedgerBatchError["code"], message: RegExp) => assert.throws(
    () => openBatch(db, { attemptIds }), (error) => error instanceof LedgerBatchError && error.code === code && message.test(error.message));
  refuse([], "BATCH_INVALID", /distinct attempts that exist/);
  refuse([other[0]!, other[0]!], "BATCH_INVALID", /distinct attempts that exist/);
  refuse([other[0]!, "att_missing"], "BATCH_INVALID", /distinct attempts that exist/);
  refuse([other[0]!, ids[0]!], "BATCH_INVALID", /belong to one run/);
  refuse([ids[2]!], "BATCH_NOT_PLANNED", /only planned/);
  const second = openBatch(db, { attemptIds: [other[0]!] });
  refuse([other[0]!, other[1]!], "BATCH_INVALID", /at most one batch/);
  assert.equal(batchOfAttempt(db, other[1]!), null, "a refused link leaves no batch behind");
  assert.equal(batchOfAttempt(db, other[0]!)?.id, second.id);
  assert.equal(listAttempts(db, { runId: "run2" }).length, 2);
});

test("settleBatchShort fails only the attempts after the delivered ones and leaves the delivered ones as they are", () => {
  const db = openDb();
  const { ids, batch } = sentBatch(db, 3);
  const tail = settleBatchShort(db, batch.id, 2);
  assert.deepEqual(tail.map((attempt) => attempt.id), [ids[2]]);
  assert.deepEqual(states(db, ids), ["submitting", "submitting", "failed"], "the delivered attempts are committed by their own result, not here");
  assert.equal(getAttempt(db, ids[2]!)!.reasonCode, BATCH_SHORT_CODE);
  // An attempt something else already settled is left alone, and settling twice changes nothing.
  transitionAttempt(db, { attemptId: ids[0]!, from: "submitting", to: "unknown", patch: { reasonCode: "X", stage: "settled" } });
  const again = settleBatchShort(db, batch.id, 0);
  assert.deepEqual(states(db, ids), ["unknown", "failed", "failed"]);
  assert.deepEqual(again.map((attempt) => attempt.status), ["unknown", "failed", "failed"]);
  assert.throws(() => settleBatchShort(db, batch.id, 4), (error: unknown) => error instanceof LedgerBatchError && error.code === "BATCH_INVALID");
});
