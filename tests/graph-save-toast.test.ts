import test from "node:test";
import assert from "node:assert/strict";
import { withJobTrackingUi } from "./_jobTrackingUiFixture.ts";
import { graphSaveRejectionMessage } from "../ui/src/lib/graphSaveRejection.ts";

const node = { id: "big", type: "imageNode", position: { x: 0, y: 0 },
  data: { clientId: "big", serverNodeId: null, parentServerNodeId: null, imageUrl: null, status: "empty", pendingRequestId: null, prompt: "p" } };

function refusal(code: string, status: number, details: Record<string, unknown>) {
  return Response.json({ error: { code, message: "refused", details } }, { status });
}

test("a refused save reaches the user as a toast that names the node and the limit", async () => {
  await withJobTrackingUi(async (f) => {
    f.route("PUT", "/api/sessions/s1/graph", () => refusal("GRAPH_PAYLOAD_TOO_LARGE", 413,
      { kind: "node", id: "big", field: "data", chars: 2_500_068, limit: 100_000 }));
    const store = f.runtime.useAppStore;
    store.setState({ activeSessionId: "s1", activeSessionGraphVersion: 3, sessionLoading: false, graphNodes: [node] as never, graphEdges: [], locale: "en" });
    store.getState().scheduleGraphSave();
    await assert.rejects(store.getState().flushGraphSave("manual"), /could not be saved/);
    const toast = store.getState().toast;
    assert.equal(toast?.error, true);
    assert.match(toast!.message, /not saved/);
    assert.match(toast!.message, /big/);
    assert.match(toast!.message, /2500068/);
    assert.match(toast!.message, /100000/);
    assert.equal(store.getState().activeSessionGraphVersion, 3, "the client keeps its version: nothing was stored");
  });
});

test("an over-long id gets its own message, and unrelated failures stay quiet", async () => {
  assert.deepEqual(graphSaveRejectionMessage({ code: "GRAPH_FIELD_TOO_LONG", details: { kind: "edge", id: "e", field: "source", chars: 10_001, limit: 10_000 } }),
    { key: "toast.graphSaveFieldTooLong", vars: { kind: "edge", id: "e", field: "source", chars: 10_001, limit: 10_000 } });
  assert.equal(graphSaveRejectionMessage({ code: "GRAPH_NODE_INVALID" })?.key, "toast.graphSaveRejected");
  assert.equal(graphSaveRejectionMessage({ code: "GRAPH_DATA_UNSERIALIZABLE" })?.key, "toast.graphSaveRejected");
  assert.equal(graphSaveRejectionMessage({ code: "GRAPH_VERSION_CONFLICT" }), null);
  assert.equal(graphSaveRejectionMessage(new Error("network")), null);
  assert.equal(graphSaveRejectionMessage(undefined), null);
});

const ENGLISH_TERMS = /\b(node|edge|nodes|edges|source|target|id)\b/i;

async function failedSave(locale: string, response: () => Response) {
  let message = "";
  await withJobTrackingUi(async (f) => {
    f.route("PUT", "/api/sessions/s1/graph", response);
    const store = f.runtime.useAppStore;
    store.setState({ activeSessionId: "s1", activeSessionGraphVersion: 3, sessionLoading: false, graphNodes: [node] as never, graphEdges: [], locale: locale as never });
    store.getState().scheduleGraphSave();
    await assert.rejects(store.getState().flushGraphSave("manual"));
    assert.equal(store.getState().toast?.error, true);
    message = store.getState().toast!.message;
  });
  return message;
}

test("the Korean refusal toast localizes node and edge terms and names the affected item", async () => {
  const message = await failedSave("ko", () => refusal("GRAPH_PAYLOAD_TOO_LARGE", 413,
    { kind: "node", id: "n_8f3a91c2d4", field: "data", chars: 2_500_068, limit: 512_000 }));
  assert.match(message, /^그래프를 저장하지 못했습니다\./);
  assert.match(message, /노드 n_8f3a91c2d4/);
  assert.match(message, /2500068/);
  assert.match(message, /512000/);
  assert.doesNotMatch(message, ENGLISH_TERMS);
  const edge = await failedSave("ko", () => refusal("GRAPH_FIELD_TOO_LONG", 422,
    { kind: "edge", id: "e_77", field: "source", chars: 10_001, limit: 10_000 }));
  assert.match(edge, /연결선 e_77/);
  assert.doesNotMatch(edge, ENGLISH_TERMS);
  const invalid = await failedSave("ko", () => refusal("GRAPH_NODE_INVALID", 422, { kind: "node", id: "n_1", field: "data" }));
  assert.match(invalid, /노드 n_1/);
  assert.doesNotMatch(invalid, ENGLISH_TERMS);
});

test("GRAPH_TOO_LARGE (too many nodes or edges) is told to the user in every locale", async () => {
  const response = () => Response.json({ error: { code: "GRAPH_TOO_LARGE", message: "Graph too large",
    details: { nodes: 501, edges: 10, maxNodes: 500, maxEdges: 1000 } } }, { status: 413 });
  for (const locale of ["ko", "en", "zh-Hans", "zh-Hant"]) {
    const message = await failedSave(locale, response);
    assert.match(message, /501/, locale);
    assert.match(message, /500/, locale);
    assert.doesNotMatch(message, /\{\w+\}/, `${locale}: no unfilled placeholder`);
  }
  assert.equal(graphSaveRejectionMessage({ code: "GRAPH_TOO_LARGE", status: 413, details: { nodes: 501, edges: 10, maxNodes: 500, maxEdges: 1000 } })?.key, "toast.graphSaveTooManyItems");
});

test("a body-parser 413 (request body over the server limit) is told to the user in every locale", async () => {
  // express.json answers a body over its limit with 413 and no GRAPH_* code.
  const response = () => Response.json({ error: { code: "INTERNAL_ERROR", message: "request entity too large" } }, { status: 413 });
  const messages = new Set<string>();
  for (const locale of ["ko", "en", "zh-Hans", "zh-Hant"]) {
    const message = await failedSave(locale, response);
    assert.doesNotMatch(message, /\{\w+\}|toast\./, locale);
    assert.doesNotMatch(message, /request entity too large|INTERNAL_ERROR/, locale);
    messages.add(message);
  }
  assert.equal(messages.size, 4, "each locale has its own text");
  assert.equal(graphSaveRejectionMessage({ status: 413, code: "INTERNAL_ERROR" })?.key, "toast.graphSaveBodyTooLarge");
  assert.equal(graphSaveRejectionMessage({ status: 500, code: "INTERNAL_ERROR" }), null);
});

test("a save the server trimmed (droppedEdges > 0) warns the user, and a clean save stays quiet", async () => {
  for (const locale of ["ko", "en", "zh-Hans", "zh-Hant"]) {
    await withJobTrackingUi(async (f) => {
      f.route("PUT", "/api/sessions/s1/graph", () => Response.json({ ok: true, nodes: 1, edges: 3, graphVersion: 4, droppedEdges: 2 }));
      const store = f.runtime.useAppStore;
      store.setState({ activeSessionId: "s1", activeSessionGraphVersion: 3, sessionLoading: false, graphNodes: [node] as never, graphEdges: [], locale: locale as never, toast: null });
      store.getState().scheduleGraphSave();
      await store.getState().flushGraphSave("manual");
      assert.equal(store.getState().activeSessionGraphVersion, 4, `${locale}: the save itself succeeded`);
      const toast = store.getState().toast;
      assert.ok(toast, `${locale}: a toast was shown`);
      assert.equal(toast!.error, true);
      assert.match(toast!.message, /2/);
      assert.doesNotMatch(toast!.message, /\{\w+\}|toast\./);
    });
  }
  await withJobTrackingUi(async (f) => {
    f.route("PUT", "/api/sessions/s1/graph", () => Response.json({ ok: true, nodes: 1, edges: 0, graphVersion: 4 }));
    const store = f.runtime.useAppStore;
    store.setState({ activeSessionId: "s1", activeSessionGraphVersion: 3, sessionLoading: false, graphNodes: [node] as never, graphEdges: [], locale: "en", toast: null });
    store.getState().scheduleGraphSave();
    await store.getState().flushGraphSave("manual");
    assert.equal(store.getState().toast, null);
  });
});
