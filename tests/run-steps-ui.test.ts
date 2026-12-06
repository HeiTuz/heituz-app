import assert from "node:assert/strict";
import { test } from "node:test";
import { loadUiModule } from "./_renderUi.ts";

/**
 * The step bar and the graph's prompt node (P5b S8), rendered to markup: what each state says, that the refined prompt is folded
 * away until asked for, and that a step in doubt never says 0 or confirmed. The ledger's states are tested in run-steps-model.test.ts.
 */

interface Rendered {
  setLocale(locale: string): void;
  bar(run: unknown): string;
  node(data: Record<string, unknown>): string;
}

async function load(): Promise<Rendered> {
  return loadUiModule<Rendered>(`
    import { createElement } from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { ReactFlowProvider } from "@xyflow/react";
    import { useAppStore } from "./ui/src/store/useAppStore";
    import { useFormRunStore } from "./ui/src/store/formRunState";
    import { RunStepsBar } from "./ui/src/components/form/RunStepsBar.tsx";
    import { PromptWorkflowNode } from "./ui/src/components/node-canvas/PromptWorkflowNode.tsx";
    export const setLocale = (locale) => { Object.assign(useAppStore.getState(), { locale }); };
    export const bar = (run) => { Object.assign(useFormRunStore.getInitialState(), { run }); return renderToStaticMarkup(createElement(RunStepsBar)); };
    export const node = (data) => renderToStaticMarkup(createElement(ReactFlowProvider, null,
      createElement(PromptWorkflowNode, { id: "mpw", data: { nodeType: "mpw", prompt: "", clientId: "c", serverNodeId: null, parentServerNodeId: null, imageUrl: null, status: "idle", pendingRequestId: null, ...data }, selected: false })));`);
}

const REFINED = "REFINED-PROMPT-SENTINEL: a harbour at dusk";
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const attempt = (state: string, over: Record<string, unknown> = {}) => ({ attemptId: "a", number: 1, state, supersedes: null, provider: "oauth", model: "m", renderer: null, providerTaskId: null, stage: null,
  reasonCode: null, reason: null, requestHash: "h", reconcilable: false, result: null, resultText: null, results: [], createdAt: 1, submittedAt: 2, finishedAt: 3, ...over });
const step = (nodeId: string, state: string, attempts: unknown[], over: Record<string, unknown> = {}) => ({ stepId: nodeId, ordinal: 0, nodeId, nodeType: nodeId === "mpw" ? "mpw.enhance" : "image.generate", requestId: nodeId,
  disposition: "run", dependsOn: [], estimate: { unit: nodeId === "mpw" ? "text" : "images", amount: 1, source: "t" }, reasonCode: null, reason: null, state, inputHash: "i",
  reuse: { policy: "if-same-input", candidate: null, applied: false }, resultText: null, reusedFromAttemptId: null, clientSnapshot: null, attempts, ...over });
const run = (steps: unknown[], bindings: Record<string, unknown> = { mpwEnabled: true }) => ({ schema: "imggen2.run/1", runId: "r", requestId: "q", state: "running", steps,
  provenance: { workflowHash: "w", template: { id: "basic-image", version: 1 }, bindings } });
const promptDone = () => step("mpw", "succeeded", [attempt("succeeded", { resultText: REFINED })], { resultText: REFINED });
const itemOf = (html: string, state: string) => html.match(new RegExp(`<li[^>]*data-state="${state}"[^>]*>[\\s\\S]*?</li>`))?.[0] ?? "";
const stepOf = (html: string, id: string) => html.match(new RegExp(`<li[^>]*data-step="${id}"[^>]*>[\\s\\S]*?</li>`))?.[0] ?? "";

test("a finished run lists both steps with what each used, and the refined prompt is folded", async () => {
  const view = await load();
  view.setLocale("ko");
  const html = view.bar(run([promptDone(), step("image", "succeeded", [attempt("succeeded", { results: [{ filename: "a" }] })])]));
  assert.match(text(html), /① 프롬프트 다듬기 완료 내 계정 텍스트 1회 사용/);
  assert.match(text(html), /② 이미지 생성 완료 내 계정 1장 사용/);
  assert.match(html, /<details class="run-steps__refined"><summary>다듬어진 프롬프트 보기<\/summary>/);
  assert.doesNotMatch(html, /<details[^>]*\sopen/, "folded until the user opens it");
  assert.match(html, /aria-label="단계 진행"/);
  view.setLocale("en");
  assert.match(text(view.bar(run([promptDone(), step("image", "succeeded", [attempt("succeeded")])]))), /② Make the image Done Used 1 image\(s\) on your account/);
});

test("a step in doubt says to check whether it was billed, never 0 or confirmed", async () => {
  const view = await load();
  for (const locale of ["ko", "en", "zh-Hans", "zh-Hant"]) {
    view.setLocale(locale);
    const doubt = itemOf(view.bar(run([promptDone(), step("image", "unknown", [attempt("unknown")])])), "unknown");
    assert.ok(doubt, `${locale}: the step is shown as in doubt`);
    assert.match(doubt, /data-charge="unknown"/);
    assert.doesNotMatch(text(doubt), /0|확정|confirm|确定|確定/i, `${locale}: ${text(doubt)}`);
  }
  view.setLocale("ko");
  assert.match(text(itemOf(view.bar(run([promptDone(), step("image", "unknown", [attempt("unknown")])])), "unknown")), /결과 확인 필요 과금 여부 확인 필요/);
});

test("MPW off shows the prompt step bypassed at no cost, and a reused step says it cost nothing", async () => {
  const view = await load();
  view.setLocale("ko");
  const off = view.bar(run([step("image", "submitting", [attempt("submitting")])], { mpwEnabled: false }));
  assert.match(text(itemOf(off, "bypassed")), /① 프롬프트 다듬기 우회 우회 · 비용 없음/);
  assert.doesNotMatch(off, /run-steps__refined/);
  const reused = view.bar(run([promptDone(), step("image", "succeeded", [], { disposition: "reuse", reusedFromAttemptId: "old" })]));
  assert.match(text(stepOf(reused, "image")), /② 이미지 생성 완료 재사용 · 비용 없음/);
});

test("without a run the bar is not on screen at all", async () => {
  const view = await load();
  assert.equal(view.bar(null), "");
});

test("a graph's MPW node wears the chip of what its run did, and previews its text", async () => {
  const view = await load();
  view.setLocale("ko");
  const ran = view.node({ mpwEnabled: true, workflowPhase: "ready", workflowOrigin: "run", workflowOutput: REFINED });
  assert.match(ran, /data-chip="run"[\s\S]*?>실행</);
  assert.match(ran, /class="workflow-node__output"[^>]*>REFINED-PROMPT-SENTINEL/);
  assert.match(view.node({ mpwEnabled: true, workflowPhase: "ready", workflowOrigin: "reused" }), /data-chip="reused"[\s\S]*?>재사용</);
  assert.match(view.node({ mpwEnabled: false }), /data-chip="bypassed"[\s\S]*?>우회</);
  assert.doesNotMatch(view.node({ mpwEnabled: true }), /workflow-node__chip/, "nothing has run");
  // Every word of the node comes from the dictionary: in English no Korean is left on it.
  view.setLocale("en");
  const english = text(view.node({ mpwEnabled: true, mpwModel: "retired-model", workflowPhase: "ready", workflowOrigin: "run", workflowOutput: REFINED }));
  assert.doesNotMatch(english, /[가-힣]/);
  assert.match(english, /Account/);
  assert.match(english, /Ran/);
});

test("an MPW node has no switch of its own; only an older node saved as off says so, with a way to turn it on or take it out", async () => {
  const view = await load();
  view.setLocale("ko");
  for (const data of [{}, { mpwEnabled: true }]) {
    const wired = view.node(data);
    assert.doesNotMatch(wired, /type="checkbox"/, "a wired node is used: there is nothing to tick");
    assert.doesNotMatch(wired, /workflow-node__disabled/);
  }
  const off = view.node({ mpwEnabled: false });
  assert.doesNotMatch(off, /type="checkbox"/);
  assert.match(text(off), /이 노드는 꺼져 있습니다\s*켜기\s*노드 빼기/);
  assert.match(off, /class="workflow-node__disabled nodrag"/);
  // The sign-in model node always runs, whatever an old field says.
  assert.doesNotMatch(view.node({ mpwEnabled: false, authModelNode: true, mpwEngine: "codex" }), /workflow-node__disabled/);
  view.setLocale("en");
  assert.match(text(view.node({ mpwEnabled: false })), /This node is off\s*Turn on\s*Remove node/);
});
