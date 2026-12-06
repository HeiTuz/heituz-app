import assert from "node:assert/strict";
import { test } from "node:test";
import { withJobTrackingUi } from "./_jobTrackingUiFixture.ts";
import { loadUiModule } from "./_renderUi.ts";
import type { AppState } from "../ui/src/store/storeTypes.ts";

for (const reason of ["manual", "beforeunload"] as const) {
  test(`all deleted nodes stay deleted after ${reason} save and session reload`, async () => {
    await withJobTrackingUi(async (f) => {
      const store = f.runtime.useAppStore;
      let graph: object = { nodes: [{ id: "a", x: 0, y: 0,
        data: { prompt: "ready", status: "ready", imageUrl: "/generated/a.png" } }], edges: [] };
      let version = 3;
      f.route("GET", "/api/sessions/s1", () => Response.json({ session: { ...graph, id: "s1", graphVersion: version } }));
      f.route("PUT", "/api/sessions/s1/graph", (request) => {
        assert.equal(request.headers.get("If-Match"), String(version));
        assert.equal(typeof request.body, "object");
        assert.ok(request.body);
        graph = request.body as object;
        return Response.json({ ok: true, nodes: 0, edges: 0, graphVersion: ++version });
      });
      // The old empty bootstrap fixture remains protected until an actual graph is received.
      store.setState({ activeSessionId: "bootstrap", activeSessionGraphVersion: 3, graphNodes: [], graphEdges: [] });
      store.getState().scheduleGraphSave();
      await store.getState().flushGraphSave();
      f.runtime.flushGraphSaveBeacon(store.getState);
      assert.equal(f.requests.length, 0);

      await store.getState().switchSession("s1");
      store.getState().deleteNodes(store.getState().graphNodes.map((node) => node.data.clientId));
      if (reason === "manual") await store.getState().flushGraphSave();
      else f.runtime.flushGraphSaveBeacon(store.getState);
      assert.deepEqual(graph, { nodes: [], edges: [] });
      assert.equal(version, 4);
      store.setState({ activeSessionId: null });
      await store.getState().switchSession("s1");
      assert.deepEqual(store.getState().graphNodes, []);
      assert.equal(store.getState().activeSessionGraphVersion, 4);
    });
  });
}

test("a newly created graph can save deletion after its first successful save", async () => {
  await withJobTrackingUi(async (f) => {
    const store = f.runtime.useAppStore;
    let saved: unknown;
    let version = 0;
    f.route("PUT", "/api/sessions/new/graph", (request) => {
      saved = request.body;
      return Response.json({ ok: true, graphVersion: ++version });
    });
    store.setState({ activeSessionId: "new", activeSessionGraphVersion: 0 });
    const id = store.getState().addRootNode();
    await store.getState().flushGraphSave();
    store.getState().deleteNodes([id]);
    await store.getState().flushGraphSave();
    assert.deepEqual(saved, { nodes: [], edges: [] });
    assert.equal(version, 2);
  });
});

async function loadBatchHook() {
  return loadUiModule<{ batch(state: AppState): (policy: string) => void }>(`
    import { createElement } from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { useAppStore } from "./ui/src/store/useAppStore";
    import { useConfirmedNodeBatchRun } from "./ui/src/components/node-canvas/useConfirmedNodeBatchRun.ts";
    export function batch(state) {
      Object.assign(useAppStore.getState(), state);
      let run;
      function Probe() { run = useConfirmedNodeBatchRun(); return null; }
      renderToStaticMarkup(createElement(Probe));
      return run;
    }
  `);
}

test("missing-only quotes missing targets with upstream reuse; regenerate-all still disables both policies", async () => {
  const ui = await loadBatchHook();
  for (const policy of ["missing-only", "regenerate-all", "needed", "dirty"]) {
    await withJobTrackingUi(async (f) => {
      const store = f.runtime.useAppStore;
      const ready = f.runtime.mapSessionToGraph({ id: "s1", title: "", createdAt: 0, updatedAt: 0, graphVersion: 3,
        nodes: [{ id: "a", x: 0, y: 0, data: { status: "ready", imageUrl: "/generated/a.png" } },
          { id: "b", x: 1, y: 0, data: { status: "empty" } }], edges: [] });
      store.setState({ ...ready, activeSessionId: "s1", activeSessionGraphVersion: 3,
        graphEdges: [{ id: "ab", source: "a", target: "b" }] });
      let quoted: unknown;
      f.route("PUT", "/api/sessions/s1/graph", () => Response.json({ ok: true, graphVersion: 4 }));
      f.route("POST", "/api/runs", (request) => {
        quoted = request.body;
        return Response.json({ requestId: "quote", planHash: "h", steps: [], unchanged: [],
          summary: { run: 0, reuse: 0, unchanged: 0, estimate: { byUnit: {}, spend: 0, unavailableSteps: 0 } } });
      });
      let work: Promise<void> | undefined;
      // Dirty planning accepts exactly one target.
      if (policy === "dirty") store.setState({ graphNodes: store.getState().graphNodes.slice(1), graphEdges: [] });
      ui.batch({ ...store.getState(), runNodeScoped: (...args) => {
        work = store.getState().runNodeScoped(...args);
        return work;
      } })(policy);
      assert.ok(work);
      await work;
      assert.ok(quoted && typeof quoted === "object");
      assert.ok("reuse" in quoted && "upstreamReuse" in quoted && "targets" in quoted);
      assert.equal(quoted.reuse, policy === "missing-only" || policy === "regenerate-all" ? "never" : "if-same-input");
      assert.equal(quoted.upstreamReuse, policy === "regenerate-all" ? "never" : "if-same-input");
      assert.deepEqual(quoted.targets, policy === "missing-only" || policy === "dirty" ? ["b"] : ["a", "b"]);
    });
  }
});
