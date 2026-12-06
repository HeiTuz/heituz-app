import { test } from "node:test";
import assert from "node:assert/strict";
import { logHandler } from "../scripts/live-check/matrixJudgeMethods.mjs";

function judge(expect: Record<string, unknown>, meta: Record<string, unknown>) {
  const call = { expect, meta, measures: {}, gates: [] as { method: string; state: string }[] };
  logHandler(call);
  return call.gates[0].state;
}

test("B32 absent payload evidence stays unobserved even when planner count exists", () => {
  const expect = { payloadHasQuality: false };
  assert.equal(judge(expect, { plannerPrompts: 1 }), "unobserved");
  assert.equal(judge(expect, { payloadHasQuality: false }), "pass");
  assert.equal(judge(expect, { payloadHasQuality: true }), "fail");
});

test("B33 planner count alias cannot stand in for unreported prompt prefixes", () => {
  const promptPrefixes = ["[Image 1 of 2]", "[Image 2 of 2]"];
  const expect = { plannerLogs: 2, promptPrefixes };
  assert.equal(judge(expect, { plannerPrompts: 2 }), "unobserved");
  assert.equal(judge(expect, { plannerPrompts: 2, promptPrefixes }), "pass");
  assert.equal(judge(expect, { plannerPrompts: 1, promptPrefixes }), "fail");
  assert.equal(judge(expect, { plannerPrompts: 2, promptPrefixes: [] }), "fail");
});

test("explicit planner count and unknown log expectations remain conservative", () => {
  assert.equal(judge({ plannerPrompts: 3 }, { plannerPrompts: 3 }), "pass");
  assert.equal(judge({ plannerPrompts: 3 }, {}), "unobserved");
  assert.equal(judge({ plannerPrompts: 3 }, { plannerPrompts: 2 }), "fail");
  assert.equal(judge({}, { plannerPrompts: 3 }), "unobserved");
});
