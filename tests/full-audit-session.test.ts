import test from "node:test";
import assert from "node:assert/strict";
import { withJobTrackingUi, type JobTrackingUiFixture } from "./_jobTrackingUiFixture.ts";
import type { GraphNode } from "../ui/src/store/storeTypes.ts";

const edited: GraphNode = { id: "edited", type: "imageNode", position: { x: 0, y: 0 },
  data: { clientId: "edited", serverNodeId: null, parentServerNodeId: null, imageUrl: null,
    status: "empty", pendingRequestId: null, prompt: "edited" } };
const session = (id: string, graphVersion = 0) => ({ id, title: id, graphVersion, nodes: [], edges: [] });
const failure = () => Response.json({ error: { code: "INTERNAL_ERROR", message: "fixture failure" } }, { status: 500 });

function original(f: JobTrackingUiFixture) {
  const store = f.runtime.useAppStore;
  store.setState({ activeSessionId: "original", activeSessionGraphVersion: 1,
    loadedSessionGraphId: "original", sessionLoading: false, graphNodes: [edited], graphEdges: [],
    graphHistoryPast: [], graphHistoryFuture: [], toast: null });
  return store;
}

test("C1 new sessions wait for the original graph save and keep it on failure", async () => {
  for (const refused of [false, true]) await withJobTrackingUi(async (f) => {
    const store = original(f), saving = f.defer<Response>(), started = f.defer<void>();
    f.route("PUT", "/api/sessions/original/graph", () => { started.resolve(); return saving.promise; });
    f.route("POST", "/api/sessions", () => Response.json({ session: session("new") }));
    store.getState().scheduleGraphSave();
    const creating = store.getState().createAndSwitchSession("new");
    await Promise.race([started.promise, creating]);
    assert.equal(f.requests.filter((r) => r.method === "PUT").length, 1);
    assert.equal(store.getState().activeSessionId, "original");
    assert.equal(f.requests.some((r) => r.method === "POST"), false);
    saving.resolve(refused ? failure() : Response.json({ graphVersion: 2 }));
    await creating;
    assert.equal(store.getState().activeSessionId, refused ? "original" : "new");
    assert.deepEqual(store.getState().graphNodes, refused ? [edited] : []);
    assert.equal(f.requests.filter((r) => r.method === "POST").length, refused ? 0 : 1);
  });
});

test("C2 completed save failures stay dirty until a later flush saves successfully", async () => {
  await withJobTrackingUi(async (f) => {
    const store = original(f);
    let refused = true;
    f.route("PUT", "/api/sessions/original/graph", () => refused ? failure() : Response.json({ graphVersion: 2 }));
    f.route("GET", "/api/sessions/other", () => Response.json({ session: session("other") }));
    store.getState().scheduleGraphSave();
    await assert.rejects(store.getState().flushGraphSave("manual"));
    await store.getState().switchSession("other");
    assert.equal(store.getState().activeSessionId, "original");
    assert.deepEqual(store.getState().graphNodes, [edited]);
    assert.equal(f.requests.filter((r) => r.method === "PUT").length, 2);
    refused = false;
    await store.getState().flushGraphSave("manual");
    assert.equal(store.getState().activeSessionGraphVersion, 2);
    await store.getState().flushGraphSave("manual");
    assert.equal(f.requests.filter((r) => r.method === "PUT").length, 3);
    await store.getState().switchSession("other");
    assert.equal(store.getState().activeSessionId, "other");
  });
});

test("C3 only the latest session selection owns graph, loading, errors and persistence", async () => {
  for (const lateFailure of [false, true]) await withJobTrackingUi(async (f) => {
    const store = original(f), first = f.defer<Response>(), second = f.defer<Response>();
    const firstStarted = f.defer<void>(), secondStarted = f.defer<void>();
    f.route("GET", "/api/sessions/first", () => { firstStarted.resolve(); return first.promise; });
    f.route("GET", "/api/sessions/second", () => { secondStarted.resolve(); return second.promise; });
    const selectingFirst = store.getState().switchSession("first");
    await firstStarted.promise;
    const selectingSecond = store.getState().switchSession("second");
    await secondStarted.promise;
    if (lateFailure) {
      first.resolve(failure());
      await selectingFirst;
      assert.equal(store.getState().sessionLoading, true);
      assert.equal(store.getState().toast, null);
    }
    second.resolve(Response.json({ session: session("second") }));
    await selectingSecond;
    if (!lateFailure) {
      first.resolve(Response.json({ session: session("first") }));
      await selectingFirst;
    }
    assert.equal(store.getState().activeSessionId, "second");
    assert.equal(store.getState().sessionLoading, false);
    assert.deepEqual(store.getState().graphNodes, []);
    assert.equal(f.storage.getItem("imggen2.activeSessionId"), "second");
    assert.equal(store.getState().toast, null);
  });
});
