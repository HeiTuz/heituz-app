import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { classifyBatchFailure, KIND_BY_CODE, type BatchCellNext, type BatchCellReason } from "../ui/src/lib/batchFailureReason.ts";
import { jobFailure } from "../lib/fal/failure.ts";

/**
 * Why one cell of a batch failed, and what to do about it: the pure rules the batch surface reads. No store, no network.
 * The contract that matters most is at the bottom: a cell whose result is in doubt is never retryable.
 */

const failed = (reasonCode: string | null | undefined) => classifyBatchFailure({ outcome: "failed", reasonCode });

test("a rate limit is busy: wait a moment and send the cell again", () => {
  for (const code of ["OAUTH_RATE_LIMITED", "GROK_RATE_LIMITED", "NAI_RATE_LIMITED", "FAL_RATE_LIMITED", "LANE_COOLDOWN", "UPSTREAM_5XX"]) {
    assert.deepEqual(failed(code), { kind: "busy", next: "wait-retry", retryable: true }, code);
  }
});

test("a missing session, key or quota needs the user: sending it again gives the same answer", () => {
  for (const code of ["AUTH_CHATGPT_REQUIRED", "OAUTH_SESSION_EXPIRED", "NAI_API_KEY_MISSING", "ACCOUNT_LIMIT_REACHED", "GROK_USAGE_EXHAUSTED"]) {
    assert.deepEqual(failed(code), { kind: "login", next: "reconnect", retryable: false }, code);
  }
});

test("a refusal is about the prompt: the prompt has to change, not the timing", () => {
  for (const code of ["MODERATION_REFUSED", "SAFETY_REFUSAL", "GROK_IMAGE_MODERATION_BLOCKED", "MINIMAX_SAFETY_BLOCKED"]) {
    assert.deepEqual(failed(code), { kind: "refused", next: "edit-prompt", retryable: false }, code);
  }
});

test("a bad request is about the inputs: the node has to change before anything is sent again", () => {
  for (const code of ["INVALID_REQUEST", "REF_TOO_LARGE", "REF_TOO_MANY", "TOO_MANY_INPUT_IMAGES", "KIE_COUNT_UNSUPPORTED", "NODE_COUNT_INVALID"]) {
    assert.deepEqual(failed(code), { kind: "other", next: "fix-input", retryable: false }, code);
  }
});

test("fal codes the provider can bill map to non-retryable classifications", () => {
  // Content policy: the provider refused the prompt; only a new prompt can succeed.
  assert.deepEqual(failed("FAL_CONTENT_POLICY"), { kind: "refused", next: "edit-prompt", retryable: false });
  // Input rejection: the request itself was wrong; the node has to change.
  assert.deepEqual(failed("FAL_INPUT_REJECTED"), { kind: "other", next: "fix-input", retryable: false });
  assert.deepEqual(failed("FAL_SUBMISSION_REJECTED"), { kind: "other", next: "fix-input", retryable: false });
  assert.deepEqual(failed("FAL_ACCOUNT_LOCKED"), { kind: "busy", next: "wait-retry", retryable: true });
});

test("real fal error types classify consistently with the table", () => {
  // Representative error types fal emits, mapped through jobFailure -> error.code -> classifyBatchFailure.
  const cases: Array<{ errorType: string; expect: BatchCellReason }> = [
    { errorType: "content_policy_violation", expect: { kind: "refused", next: "edit-prompt", retryable: false } },
    { errorType: "bad_request", expect: { kind: "other", next: "fix-input", retryable: false } },
    { errorType: "image_too_large", expect: { kind: "other", next: "fix-input", retryable: false } },
    { errorType: "internal_error", expect: { kind: "other", next: "retry", retryable: true } },
  ];
  for (const { errorType, expect } of cases) {
    const verdict = jobFailure({ errorType, error: "test error" });
    const reason = failed(verdict.error.code);
    assert.deepEqual(reason, expect, `${errorType} -> ${verdict.error.code} -> ${reason.next}`);
  }
});

test("drift guard: every verdict code jobFailure can emit is classified, or is one a plain retry is right for", () => {
  // The verdict codes are the literals in the body of jobFailure; a code added there without a decision here fails this test.
  const source = readFileSync(new URL("../lib/fal/failure.ts", import.meta.url), "utf8");
  const body = source.slice(source.indexOf("export function jobFailure"), source.indexOf("/** The answers of a result GET"));
  const emitted = [...new Set(body.match(/FAL_[A-Z_]+/g) ?? [])];
  assert.ok(emitted.length >= 6, `jobFailure literals not found: ${emitted.join(", ")}`);
  // Failed outcomes for which sending the same cell again is the right thing, so the default (a plain retry) is the answer.
  const retryIsRight = new Set([
    "FAL_TASK_FAILED", // a server-class verdict: not charged, the same request can succeed
    "FAL_START_TIMEOUT", // the runner did not start in time
    "FAL_CANCELED_BY_REQUEST", // the request was canceled on our side; sending it again is what the user asks for
  ]);
  // An error type nobody has classified ends `unknown`: the cell is in doubt and classifyBatchFailure answers by the outcome, not the code.
  const endsUnknown = new Set(["FAL_TASK_FAILED_OTHER"]);
  for (const code of emitted) {
    if (KIND_BY_CODE[code] !== undefined) continue;
    assert.ok(retryIsRight.has(code) || endsUnknown.has(code), `${code} is emitted by jobFailure but is neither classified in KIND_BY_CODE nor decided here`);
    if (retryIsRight.has(code)) assert.equal(failed(code).retryable, true, code);
  }
  // The allowlists describe what jobFailure really does: an unseen type is unknown, the others are failed.
  assert.equal(jobFailure({ errorType: "some_type_nobody_classified" }).error.outcome, "unknown");
  for (const errorType of ["internal_error", "startup_timeout", "client_cancelled", "content_policy_violation", "bad_request"]) {
    assert.equal(jobFailure({ errorType }).error.outcome, "failed", errorType);
  }
  assert.equal(classifyBatchFailure({ outcome: "doubt", reasonCode: "FAL_TASK_FAILED_OTHER" }).retryable, false);
});

test("a skipped cell whose step before failed can simply be sent again", () => {
  assert.deepEqual(classifyBatchFailure({ outcome: "skipped", reasonCode: "UPSTREAM_FAILED" }), { kind: "other", next: "retry", retryable: true });
});

test("a canceled cell is what the ledger settled before sending: sending it again is the whole point", () => {
  assert.deepEqual(classifyBatchFailure({ outcome: "canceled", reasonCode: null }), { kind: "canceled", next: "retry", retryable: true });
  assert.deepEqual(classifyBatchFailure({ outcome: "canceled", reasonCode: "OAUTH_RATE_LIMITED" }), { kind: "canceled", next: "retry", retryable: true });
});

test("a result in doubt is looked at, never sent again, whatever code came with it", () => {
  assert.deepEqual(classifyBatchFailure({ outcome: "doubt", reasonCode: null }), { kind: "doubt", next: "check-result", retryable: false });
  // The code may say "rate limit" or even "success"; the outcome says the answer to the request is unknown.
  assert.deepEqual(classifyBatchFailure({ outcome: "doubt", reasonCode: "OAUTH_RATE_LIMITED" }), { kind: "doubt", next: "check-result", retryable: false });
  assert.deepEqual(classifyBatchFailure({ outcome: "doubt", reasonCode: "MODERATION_REFUSED" }), { kind: "doubt", next: "check-result", retryable: false });
  assert.deepEqual(classifyBatchFailure({ outcome: "doubt", reasonCode: "UPSTREAM_UNKNOWN" }), { kind: "doubt", next: "check-result", retryable: false });
  // The doubt wins over the cell's own outcome too: a step skipped because the step before it is unknown is doubtful.
  assert.deepEqual(classifyBatchFailure({ outcome: "skipped", reasonCode: "UPSTREAM_UNKNOWN" }), { kind: "doubt", next: "check-result", retryable: false });
});

test("a code the table does not know is busy by its shape, and otherwise a plain retry", () => {
  assert.deepEqual(failed("SOME_NEW_RATE_LIMITED"), { kind: "busy", next: "wait-retry", retryable: true });
  assert.deepEqual(failed("SOME_NEW_5XX"), { kind: "busy", next: "wait-retry", retryable: true });
  assert.deepEqual(failed("SOMETHING_COOLDOWN"), { kind: "busy", next: "wait-retry", retryable: true });
  assert.deepEqual(failed("SOME_UNHEARD_OF_CODE"), { kind: "other", next: "retry", retryable: true });
  assert.deepEqual(failed(null), { kind: "other", next: "retry", retryable: true });
  assert.deepEqual(failed(undefined), { kind: "other", next: "retry", retryable: true });
  assert.deepEqual(failed(""), { kind: "other", next: "retry", retryable: true });
});

test("the whole table is answered, and every code lands on one of the five kinds with a usable action", () => {
  const kinds = new Set(["busy", "login", "refused", "other", "canceled", "doubt"]);
  const nexts = new Set<BatchCellNext>(["wait-retry", "reconnect", "edit-prompt", "retry", "check-result", "fix-input"]);
  assert.ok(Object.keys(KIND_BY_CODE).length > 40, "the table holds the codes the lanes use");
  for (const code of Object.keys(KIND_BY_CODE)) {
    const reason = failed(code);
    assert.ok(kinds.has(reason.kind), `${code} -> ${reason.kind}`);
    assert.ok(nexts.has(reason.next), `${code} -> ${reason.next}`);
    assert.equal(typeof reason.retryable, "boolean", code);
    // A retryable cell must not be one the user has to fix first, and vice versa.
    assert.equal(reason.retryable, reason.next === "wait-retry" || reason.next === "retry", `${code} -> ${reason.next}`);
  }
});

test("nothing in the table is canceled, and the only doubtful code is the step before it being unknown", () => {
  const doubtful: string[] = [];
  for (const code of Object.keys(KIND_BY_CODE)) {
    const reason = failed(code);
    assert.notEqual(reason.kind, "canceled", code);
    if (reason.kind === "doubt") doubtful.push(code);
  }
  assert.deepEqual(doubtful, ["UPSTREAM_UNKNOWN"]);
});

test("fal faults of the operator never ask the user to reconnect: the model is unavailable, so wait", () => {
  for (const code of ["FAL_AUTH_REJECTED", "FAL_NOT_CONFIGURED", "FAL_LOOKUP_UNAUTHORIZED", "FAL_ACCOUNT_LOCKED", "FAL_START_TIMEOUT"]) {
    assert.deepEqual(failed(code), { kind: "busy", next: "wait-retry", retryable: true }, code);
  }
  assert.deepEqual(failed("FAL_REPEATED_CHARGEABLE_FAILURE"), { kind: "other", next: "fix-input", retryable: false });
  assert.deepEqual(failed("FAL_CONTENT_POLICY"), { kind: "refused", next: "edit-prompt", retryable: false });
});
