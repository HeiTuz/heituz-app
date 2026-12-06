import assert from "node:assert/strict";
import test from "node:test";
import { withJobTrackingUi, type JobTrackingUiFixture } from "./_jobTrackingUiFixture.ts";
import { canvasGraphToWorkflow } from "../shared/workflow/fromCanvas.ts";
import type { GraphEdge, GraphNode } from "../ui/src/store/storeTypes.ts";
import type { SessionFull } from "../ui/src/lib/api-sessions.ts";

const SESSION = "mpw-output-session";
const SENTENCE = "황혼의 항구, 젖은 부두 위로 번지는 주황빛 반사광";
const node = (id: string, type: string, data: Record<string, unknown>): GraphNode =>
  ({ id, type, position: { x: id.length * 10, y: 0 }, data: { clientId: id, serverNodeId: null, parentServerNodeId: null, prompt: "", imageUrl: null, status: "empty", ...data } }) as unknown as GraphNode;
const edge = (id: string, source: string, target: string): GraphEdge => ({ id, source, target, sourceHandle: "prompt-out", targetHandle: "prompt-in" }) as GraphEdge;

async function savedSession(f: JobTrackingUiFixture): Promise<SessionFull> {
  const saved = f.defer<SessionFull>();
  f.route("PUT", `/api/sessions/${SESSION}/graph`, (request) => {
    saved.resolve({ id: SESSION, title: "MPW 출력", createdAt: 1, updatedAt: 1, graphVersion: 2, ...request.body as Pick<SessionFull, "nodes" | "edges"> });
    return Response.json({ graphVersion: 2 });
  });
  const timer = [...f.timers].find(([, entry]) => entry.delay === 800);
  assert.ok(timer, "a graph change schedules its save");
  await f.runTimer(timer[0]);
  const result = await saved.promise;
  await f.runtime.useAppStore.getState().flushGraphSave("manual");
  return result;
}

const nodes = (mpwData: Record<string, unknown>) => [
  node("text", "textNode", { nodeType: "text-input", prompt: "항구의 저녁" }),
  node("mpw", "mpwNode", { nodeType: "mpw", mpwEnabled: true, prompt: "", workflowPhase: "ready", ...mpwData }),
  node("txt", "textSaveNode", { nodeType: "text-save" }),
];
const edges = [edge("e1", "text", "mpw"), edge("e2", "mpw", "txt")];

async function roundTrip(f: JobTrackingUiFixture, mpwData: Record<string, unknown>) {
  f.route("GET", "/api/inflight", () => Response.json({ jobs: [], terminalJobs: [] }));
  f.route("GET", "/api/history", () => Response.json({ items: [] }));
  const store = f.runtime.useAppStore;
  store.setState({ graphNodes: nodes(mpwData), graphEdges: edges, activeSessionId: SESSION, activeSessionGraphVersion: 1, sessionLoading: false });
  store.getState().scheduleGraphSave();
  const session = await savedSession(f);
  const restored = f.runtime.mapSessionToGraph(JSON.parse(JSON.stringify(session)) as SessionFull);
  return { session, mpw: restored.graphNodes.find((entry) => entry.id === "mpw")!.data };
}

test("the MPW sentence and the folded preview survive save and reload, so the text-save node still has its text", () => withJobTrackingUi(async (f) => {
  const { mpw } = await roundTrip(f, { workflowOutput: SENTENCE, outputCollapsed: true });
  assert.equal(mpw.workflowOutput, SENTENCE);
  assert.equal(mpw.outputCollapsed, true);
  assert.equal(mpw.prompt, "", "the sentence never replaces the node's own prompt");
}));

test("an MPW node that made no sentence saves none, and an unfolded preview stays unmarked", () => withJobTrackingUi(async (f) => {
  const { session, mpw } = await roundTrip(f, {});
  assert.equal(mpw.workflowOutput, undefined);
  assert.equal(mpw.outputCollapsed, undefined);
  assert.equal("workflowOutput" in (session.nodes.find((entry) => entry.id === "mpw")!.data as object), false);
}));

test("the saved sentence and fold flag are not parameters of the workflow, so a plan does not change", () => withJobTrackingUi(async (f) => {
  const { session } = await roundTrip(f, { workflowOutput: SENTENCE, outputCollapsed: true });
  const plain = canvasGraphToWorkflow({ nodes: session.nodes.map((entry) => entry.id === "mpw" ? { ...entry, data: { nodeType: "mpw", mpwEnabled: true, prompt: "" } } : entry), edges: session.edges });
  const saved = canvasGraphToWorkflow(session);
  assert.deepEqual(saved, plain);
  const params = JSON.stringify(saved.nodes.find((entry) => entry.id === "mpw"));
  assert.equal(params.includes(SENTENCE), false);
  assert.equal(params.includes("outputCollapsed"), false);
}));

test("the sentence survives a second round trip: reload, move another node, save, reload again", () => withJobTrackingUi(async (f) => {
  const first = await roundTrip(f, { workflowOutput: SENTENCE, outputCollapsed: true });
  assert.equal(first.mpw.workflowOutput, SENTENCE);
  const reloaded = f.runtime.mapSessionToGraph(JSON.parse(JSON.stringify(first.session)) as SessionFull);
  assert.equal(reloaded.graphNodes.find((entry) => entry.id === "mpw")!.data.workflowPhase, undefined, "a reloaded node has no run phase");
  const store = f.runtime.useAppStore;
  store.setState({ graphNodes: reloaded.graphNodes.map((entry) => entry.id === "text" ? { ...entry, position: { x: entry.position.x + 5, y: 0 } } : entry), graphEdges: reloaded.graphEdges });
  store.getState().scheduleGraphSave();
  const second = await savedSession(f);
  const again = f.runtime.mapSessionToGraph(JSON.parse(JSON.stringify(second)) as SessionFull).graphNodes.find((entry) => entry.id === "mpw")!.data;
  assert.equal(again.workflowOutput, SENTENCE);
  assert.equal(again.outputCollapsed, true);
}));

test("a node whose run is preparing, failed or canceled saves no sentence", () => withJobTrackingUi(async (f) => {
  for (const phase of ["preparing", "error", "canceled"]) {
    const { mpw } = await roundTrip(f, { workflowPhase: phase, workflowOutput: SENTENCE });
    assert.equal(mpw.workflowOutput, undefined, phase);
  }
}));
