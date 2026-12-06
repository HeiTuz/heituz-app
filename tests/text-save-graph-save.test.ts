import assert from "node:assert/strict";
import test from "node:test";
import { withJobTrackingUi, type JobTrackingUiFixture } from "./_jobTrackingUiFixture.ts";
import type { GraphEdge, GraphNode } from "../ui/src/store/storeTypes.ts";
import type { SessionFull } from "../ui/src/lib/api-sessions.ts";

const SESSION = "text-save-session";
const node = (id: string, type: string, data: Record<string, unknown>): GraphNode =>
  ({ id, type, position: { x: id.length * 10, y: 0 }, data: { clientId: id, serverNodeId: null, parentServerNodeId: null, prompt: "", imageUrl: null, status: "empty", ...data } }) as unknown as GraphNode;
const edge = (id: string, source: string, target: string): GraphEdge => ({ id, source, target, sourceHandle: "prompt-out", targetHandle: "prompt-in" }) as GraphEdge;

/** What the scheduled save sends, handed back as the session a reload would read. */
async function savedSession(f: JobTrackingUiFixture): Promise<SessionFull> {
  const saved = f.defer<SessionFull>();
  f.route("PUT", `/api/sessions/${SESSION}/graph`, (request) => {
    saved.resolve({ id: SESSION, title: "텍스트 저장", createdAt: 1, updatedAt: 1, graphVersion: 2, ...request.body as Pick<SessionFull, "nodes" | "edges"> });
    return Response.json({ graphVersion: 2 });
  });
  const timer = [...f.timers].find(([, entry]) => entry.delay === 800);
  assert.ok(timer, "a graph change schedules its save");
  await f.runTimer(timer[0]);
  const result = await saved.promise;
  await f.runtime.useAppStore.getState().flushGraphSave("manual");
  return result;
}

test("a text-save node is saved with the graph and comes back as a text-save node with its link", () => withJobTrackingUi(async (f) => {
  f.route("GET", "/api/inflight", () => Response.json({ jobs: [], terminalJobs: [] }));
  f.route("GET", "/api/history", () => Response.json({ items: [] }));
  const store = f.runtime.useAppStore;
  const nodes = [
    node("text", "textNode", { nodeType: "text-input", prompt: "항구의 저녁" }),
    node("mpw", "mpwNode", { nodeType: "mpw", mpwEnabled: true, workflowPhase: "ready", workflowOutput: "다듬은 문장" }),
    node("gen", "imageNode", { provider: "grok", model: "grok-imagine-image-2.0", prompt: "fixture" }),
    node("txt", "textSaveNode", { nodeType: "text-save" }),
  ];
  const edges = [edge("e1", "text", "mpw"), edge("e2", "mpw", "gen"), edge("e3", "mpw", "txt")];
  store.setState({ graphNodes: nodes, graphEdges: edges, activeSessionId: SESSION, activeSessionGraphVersion: 1, sessionLoading: false });
  store.getState().scheduleGraphSave();

  const session = await savedSession(f);
  const sent = session.nodes.find((entry) => entry.id === "txt")!.data as Record<string, unknown>;
  assert.deepEqual([sent.nodeType, sent.status], ["text-save", "empty"]);
  assert.equal(f.requests.filter((request) => request.method === "POST").length, 0, "saving a graph submits nothing");

  const restored = f.runtime.mapSessionToGraph(JSON.parse(JSON.stringify(session)) as SessionFull);
  assert.deepEqual(restored.graphNodes.map((entry) => [entry.id, entry.type]), [["text", "textNode"], ["mpw", "mpwNode"], ["gen", "imageNode"], ["txt", "textSaveNode"]]);
  assert.equal(restored.graphNodes.find((entry) => entry.id === "txt")!.data.nodeType, "text-save");
  assert.deepEqual(restored.graphEdges.map((entry) => [entry.id, entry.source, entry.target, entry.sourceHandle, entry.targetHandle]), [
    ["e1", "text", "mpw", "prompt-out", "prompt-in"], ["e2", "mpw", "gen", "prompt-out", "prompt-in"], ["e3", "mpw", "txt", "prompt-out", "prompt-in"],
  ]);
}));
