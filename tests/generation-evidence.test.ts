import assert from "node:assert/strict";
import { test } from "node:test";
import { noteGenerationRequest, noteGenerationResponse, noteGenerationPartial, notePlannerPrompts, takeGenerationEvidence } from "../lib/generationEvidence.ts";

test("terminal evidence keeps response values and numeric usage without prompts or image bytes", () => {
  noteGenerationRequest("evidence", "planner");
  noteGenerationResponse("evidence", "planner", { model: "fixture-model", reasoning: { effort: "high" },
    usage: { total_tokens: 9, output_tokens_details: { reasoning_tokens: 3 }, secret: "CANARY" },
    output: [{ type: "web_search_call" }], prompt: "CANARY" }, 200);
  noteGenerationRequest("evidence", "render", 5);
  noteGenerationResponse("evidence", "render", { size: "1536x1024", quality: "high", output_format: "jpeg", background: "opaque", data: [{ b64_json: "CANARY" }] }, 200);
  noteGenerationPartial("evidence", 0); noteGenerationPartial("evidence", 1);
  notePlannerPrompts("evidence", 3);
  const result = takeGenerationEvidence("evidence");
  assert.deepEqual(result, { echo: {
    planner: { model: "fixture-model", reasoning: { effort: "high" }, usage: { total_tokens: 9, output_tokens_details: { reasoning_tokens: 3 } }, web_search_call: 1 },
    render: { size: "1536x1024", quality: "high", output_format: "jpeg", background: "opaque", responseItems: [{ base64: true, url: false }] },
  }, upstreamReached: true, upstreamPhase: "render", upstreamHttpStatus: 200, upstreamResponsePhase: "render", renderParts: 5, partialImageIndexes: [0, 1], plannerPrompts: 3 });
  assert.doesNotMatch(JSON.stringify(result), /CANARY/);
  assert.deepEqual(takeGenerationEvidence("evidence"), {});
});
test("an absent echo stays absent and a refusal records its phase and actual HTTP status", () => {
  noteGenerationRequest("refusal", "render", 0);
  noteGenerationResponse("refusal", "render", { error: { message: "CANARY" } }, 403);
  const value = takeGenerationEvidence("refusal");
  assert.deepEqual(value.echo, { render: {} });
  assert.equal(value.failurePhase, "render");
  assert.equal(value.upstreamHttpStatus, 403);
});
test("per-stage Grok prompts accumulate and orphan evidence has a fixed bound", () => {
  notePlannerPrompts("steps", 1, true); notePlannerPrompts("steps", 1, true);
  assert.equal(takeGenerationEvidence("steps").plannerPrompts, 2);
  for (let i = 0; i < 129; i++) noteGenerationRequest(`bounded-${i}`, "render");
  assert.deepEqual(takeGenerationEvidence("bounded-0"), {});
  const last = takeGenerationEvidence("bounded-128");
  assert.equal(last.upstreamPhase, "render"); assert.equal(last.upstreamReached, undefined);
  for (let i = 1; i < 128; i++) takeGenerationEvidence(`bounded-${i}`);
});
