import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it, mock } from "node:test";
import { buildServerModelCapabilities } from "../lib/modelCapabilities.ts";
import { buildTemplateFile, parseTemplateFile } from "../lib/nodeTemplateFile.ts";
import { resolveNodePort } from "../ui/src/lib/nodePortCatalog.ts";
import { normalizeFlowConnection, isValidFlowConnection } from "../ui/src/lib/nodeConnectionValidation.ts";
import { nodeMaxImageInputs } from "../ui/src/lib/imageInputSlots.ts";
import type { GraphEdge, GraphNode, ImageNodeData } from "../ui/src/store/storeTypes.ts";
import type { ClientNodeId } from "../ui/src/lib/graph.ts";
import { withJobTrackingUi } from "./_jobTrackingUiFixture.ts";

// nodeStudioGraph reads the app store (commitGraphSnapshot); a stand-in keeps the pure insert/template helpers importable here.
// What the real store does with them is covered through the job-tracking runtime below.
mock.module("../ui/src/store/useAppStore.ts", {
  namedExports: { useAppStore: { getState: () => ({ recordGraphHistory() {}, scheduleGraphSave() {} }) } },
});
const { buildPaletteInsertion, normalizeTemplateGraph } = await import("../ui/src/lib/nodeStudioGraph.ts");

/**
 * Where the numbered image slots (`img1` ... `imgN`) show up outside the pure rules: the port catalog resolves them, a drag
 * lands on the first free one, a palette insert and a child edge start on `img1`, an old graph or template opens on slots, and
 * a model change that lowers N asks before it cuts. The pure slot rules are pinned in tests/image-input-slots.test.ts.
 */

const imageData = (id: string, data: Partial<ImageNodeData> = {}): ImageNodeData => ({
  clientId: id as ClientNodeId,
  serverNodeId: null,
  parentServerNodeId: null,
  prompt: "",
  imageUrl: null,
  status: "empty",
  pendingRequestId: null,
  pendingPhase: null,
  ...data,
});

const imageNode = (id: string, data: Partial<ImageNodeData> = {}): GraphNode =>
  ({ id, type: "imageNode", position: { x: 0, y: 0 }, data: imageData(id, data) }) as GraphNode;

const edge = (id: string, source: string, target: string, targetHandle: string): GraphEdge =>
  ({ id, source, target, sourceHandle: "source-right", targetHandle }) as GraphEdge;

/** The capability list the panel would be given: GPT 16 slots, Grok 5. */
const CAPABILITIES = buildServerModelCapabilities(16).capabilities;

/** The words the app shows, read from the shipped dictionaries so a refusal is pinned to the real key. */
const dictionary = (locale: string): Record<string, Record<string, Record<string, string>>> =>
  JSON.parse(readFileSync(`ui/src/i18n/${locale}.json`, "utf8"));

const panelState = (nodes: GraphNode[], graphEdges: GraphEdge[]) => ({
  locale: "en" as const, provider: "oauth" as const, imageModel: "gpt-6-luna" as const, imageToolModel: null,
  referenceLimit: 16, modelCapabilities: CAPABILITIES,
  graphNodes: nodes, graphEdges, graphHistoryPast: [], graphHistoryFuture: [], scheduleGraphSave() {},
});

describe("resolveNodePort reads a slot handle", () => {
  it("resolves imgK as its own single-input image port", () => {
    const node = imageNode("a");
    for (const slot of [1, 3, 16]) {
      assert.deepEqual(resolveNodePort(node, `img${slot}`, "input"), {
        nodeId: "a",
        handleId: `img${slot}`,
        logicalPortId: `img${slot}`,
        equivalentHandleIds: [`img${slot}`],
        direction: "input",
        type: "image",
        acceptsMany: false,
      });
    }
  });

  it("refuses handles that are not a slot, and a slot asked for as an output", () => {
    const node = imageNode("a");
    for (const handle of ["img0", "img", "img01", "img1a", "img-1", ""]) {
      assert.equal(resolveNodePort(node, handle, "input"), null, handle);
    }
    assert.equal(resolveNodePort(node, "img1", "output"), null);
  });

  it("leaves the old bindings exactly as they were", () => {
    const node = imageNode("a");
    assert.deepEqual(resolveNodePort(node, "source-in", "input"), {
      nodeId: "a", handleId: "source-in", logicalPortId: "source",
      equivalentHandleIds: ["source-in"], direction: "input", type: "image", acceptsMany: false,
    });
    assert.deepEqual(resolveNodePort(node, "refs-in", "input"), {
      nodeId: "a", handleId: "refs-in", logicalPortId: "refs",
      equivalentHandleIds: ["refs-in"], direction: "input", type: "images", acceptsMany: true,
    });
    assert.equal(resolveNodePort(node, "target-left", "input")?.logicalPortId, "image-input");
  });

  it("keeps an MPW node's own refs-in socket", () => {
    const mpw = { id: "mpw", type: "mpwNode", position: { x: 0, y: 0 }, data: { nodeType: "mpw" } } as unknown as GraphNode;
    assert.equal(resolveNodePort(mpw, "refs-in", "input")?.logicalPortId, "refs");
    assert.equal(resolveNodePort(mpw, "img1", "input"), null, "a slot is an image node's input, not an MPW node's");
  });
});

describe("a new connection lands on the first free slot", () => {
  const nodes = [imageNode("a"), imageNode("b"), imageNode("c")];
  const many = () => 16;
  const drop = (targetHandle: string, extras: GraphEdge[] = [], maxInputsOf = many) =>
    normalizeFlowConnection({ source: "a", target: "b", sourceHandle: "source-right", targetHandle }, nodes, extras, maxInputsOf);

  it("moves the old handles onto the first free slot", () => {
    assert.equal(drop("target-left").targetHandle, "img1");
    assert.equal(drop("source-right").targetHandle, "img1");
    assert.equal(drop("source-in").targetHandle, "img1");
    assert.equal(drop("refs-in").targetHandle, "img1");
    assert.equal(drop("target-left", [edge("e", "c", "b", "img1")]).targetHandle, "img2");
    assert.equal(drop("refs-in", [edge("e1", "c", "b", "img1"), edge("e2", "c", "b", "img2")]).targetHandle, "img3");
    // A named source handle is not a side: it keeps its own meaning and is not mistaken for `source-right`.
    assert.equal(drop("source-in", [edge("e", "c", "b", "img1")]).targetHandle, "img2");
  });

  it("leaves a connection that already names a slot where it is", () => {
    const named = { source: "a", target: "b", sourceHandle: "source-right", targetHandle: "img3" };
    assert.equal(normalizeFlowConnection(named, nodes, []), named);
  });

  it("asks the caller for the node's model, and never passes an old handle through", () => {
    const maxOf = () => 1;
    // Slot 1 is taken and the model takes one: the drop cannot land anywhere, so it lands on slot 1 anyway and
    // canConnectPorts refuses it with CARDINALITY. Returning the old handle instead would let the drop through.
    const blocked = normalizeFlowConnection({ source: "a", target: "b", sourceHandle: "source-right", targetHandle: "target-left" }, nodes, [edge("e", "c", "b", "img1")], maxOf);
    assert.equal(blocked.targetHandle, "img1");
    assert.equal(isValidFlowConnection({ source: "a", target: "b", sourceHandle: "source-right", targetHandle: "target-left" }, nodes, [edge("e", "c", "b", "img1")], maxOf), false);
    assert.equal(isValidFlowConnection({ source: "a", target: "b", sourceHandle: "source-right", targetHandle: "target-left" }, nodes, [], maxOf), true);
  });

  it("leaves a node that is not an image node alone", () => {
    const element = { id: "el", type: "elementReferenceNode", position: { x: 0, y: 0 }, data: { nodeType: "element-reference" } } as unknown as GraphNode;
    const intoElement = { source: "a", target: "el", sourceHandle: "refs", targetHandle: "refs" };
    assert.equal(normalizeFlowConnection(intoElement, [...nodes, element]), intoElement);
  });
});

describe("a new image node starts on img1", () => {
  it("wires a palette insert onto the node's first slot", () => {
    const sourcePort = resolveNodePort(imageNode("a"), "source-right", "output")!;
    const out = buildPaletteInsertion({
      graph: { nodes: [imageNode("a")], edges: [] },
      position: { x: 100, y: 200 },
      sourcePort,
      commandType: "image-generate",
    });
    assert.equal(out.nodes.at(-1)!.type, "imageNode");
    assert.equal(out.edges.at(-1)!.targetHandle, "img1");
    assert.equal(out.edges.at(-1)!.sourceHandle, "source-right");
  });

  it("keeps an MPW node's reference socket and the sinks' own inputs", () => {
    const sourcePort = resolveNodePort(imageNode("a"), "source-right", "output")!;
    const insert = (commandType: string) => buildPaletteInsertion({ graph: { nodes: [imageNode("a")], edges: [] }, position: { x: 0, y: 0 }, sourcePort, commandType });
    const mpw = insert("mpw");
    assert.equal(mpw.nodes.at(-1)!.type, "mpwNode");
    assert.equal(mpw.edges.at(-1)!.targetHandle, "refs-in");
    assert.equal(insert("image-save").edges.at(-1)!.targetHandle, "images-in");
    assert.equal(insert("text-save").edges.at(-1)!.targetHandle, "prompt-in");
  });

  it("makes a child and a sibling node's edge take img1", async () => {
    await withJobTrackingUi(async (f) => {
      const store = f.runtime.useAppStore;
      store.setState(panelState([imageNode("a")], []));
      const child = store.getState().addChildNode("a" as ClientNodeId);
      assert.deepEqual(store.getState().graphEdges.map((entry) => entry.targetHandle), ["img1"]);
      assert.equal(store.getState().graphEdges[0]!.target, child);
      const sibling = store.getState().addSiblingNode(child);
      const edges = store.getState().graphEdges;
      assert.equal(edges.length, 2);
      assert.equal(edges[1]!.target, sibling);
      assert.equal(edges[1]!.targetHandle, "img1");
      assert.equal(edges[1]!.source, "a", "a sibling keeps its parent's edge");
      const at = store.getState().addChildNodeAt("a" as ClientNodeId, { x: 10, y: 10 }, "source-bottom");
      assert.equal(store.getState().graphEdges.at(-1)!.target, at);
      assert.equal(store.getState().graphEdges.at(-1)!.targetHandle, "img1");
    });
  });
});

describe("connecting through the store", () => {
  it("stores an old handle on a slot and refuses a taken one", async () => {
    await withJobTrackingUi(async (f) => {
      const store = f.runtime.useAppStore;
      const toasts: string[] = [];
      store.setState({ ...panelState([imageNode("a"), imageNode("b"), imageNode("c")], []), showToast(message: string) { toasts.push(message); } });
      store.getState().connectNodes("a" as ClientNodeId, "b" as ClientNodeId, "source-right", "target-left");
      assert.deepEqual(store.getState().graphEdges.map((entry) => entry.targetHandle), ["img1"]);
      // Slot 1 is taken on `b`: the next drop goes to the first free one, `img2`.
      store.getState().connectNodes("c" as ClientNodeId, "b" as ClientNodeId, "source-right", "refs-in");
      assert.deepEqual(store.getState().graphEdges.map((entry) => entry.targetHandle), ["img1", "img2"]);
      // A connection that names a taken slot is refused with the app's own words, and nothing is added.
      store.getState().connectNodes("c" as ClientNodeId, "b" as ClientNodeId, "source-right", "img2");
      assert.equal(store.getState().graphEdges.length, 2);
      assert.equal(toasts.length, 1);
      // The app's own words for a taken input, not the browser's and not the cycle message.
      const en = dictionary("en");
      assert.equal(toasts[0], en.nodeStudio!.compatibility!.cardinality);
      assert.notEqual(toasts[0], en.edge!.cycleBlocked);
      // Prompt edges are untouched by the slot rule (and `c`->`b` already exists, so nothing more lands).
      store.getState().connectNodes("a" as ClientNodeId, "b" as ClientNodeId, "prompt-out", "prompt-in");
      assert.equal(store.getState().graphEdges.at(-1)!.targetHandle, "img2");
    });
  });

  it("grows the drawn count when a connection lands past it, in the same update", async () => {
    await withJobTrackingUi(async (f) => {
      const store = f.runtime.useAppStore;
      store.setState(panelState([imageNode("a"), imageNode("b", { inputCount: 1 }), imageNode("c")], [edge("e1", "c", "b", "img1")]));
      store.getState().connectNodes("a" as ClientNodeId, "b" as ClientNodeId, "source-right", "target-left");
      const target = store.getState().graphNodes.find((entry) => entry.id === "b")!;
      assert.equal(store.getState().graphEdges.at(-1)!.targetHandle, "img2");
      assert.equal(target.data.inputCount, 2, "the node draws the slot the new edge sits in");
    });
  });
});

describe("an old graph opens on slots", () => {
  const legacyNodes = [imageNode("a"), imageNode("b")];
  const legacyEdges = [edge("e1", "a", "b", "source-in")];

  it("normalizeTemplateGraph moves old handles onto slots", () => {
    const graph = normalizeTemplateGraph({
      nodes: [
        { id: "a", type: "image", position: { x: 0, y: 0 }, data: { prompt: "a" } },
        { id: "b", type: "image", position: { x: 300, y: 0 }, data: { prompt: "b" } },
      ],
      edges: [{ id: "e1", source: "a", target: "b", sourceHandle: "source-right", targetHandle: "source-in" }],
    } as never);
    assert.equal(graph.edges[0]!.targetHandle, "img1");
  });

  it("commitGraphSnapshot stores the converted edges and keeps the save honest", async () => {
    await withJobTrackingUi(async (f) => {
      const store = f.runtime.useAppStore;
      let saves = 0;
      store.setState({ ...panelState(legacyNodes, legacyEdges), graphHistoryPast: [], graphHistoryFuture: [], scheduleGraphSave() { saves += 1; } });
      assert.equal(f.runtime.commitGraphSnapshot({ nodes: legacyNodes, edges: legacyEdges, reason: "paste" }), true);
      assert.equal(store.getState().graphEdges[0]!.targetHandle, "img1");
      assert.equal(saves, 1);
      assert.equal(store.getState().graphHistoryPast.length, 1);
    });
  });
});

describe("reopening a session converts once, without looking like an edit", () => {
  it("mapSessionToGraph puts old handles on slots and a second read changes nothing", async () => {
    await withJobTrackingUi(async (f) => {
      const stored = {
        id: "session", graphVersion: 3,
        nodes: [
          { id: "a", x: 0, y: 0, data: { prompt: "a", provider: "oauth", model: "gpt-6-luna" } },
          { id: "b", x: 300, y: 0, data: { prompt: "b", provider: "oauth", model: "gpt-6-luna" } },
        ],
        edges: [{ id: "e1", source: "a", target: "b", data: { sourceHandle: "source-right", targetHandle: "source-in" } }],
      };
      const mapped = f.runtime.mapSessionToGraph(stored as never);
      assert.equal(mapped.graphEdges[0]!.targetHandle, "img1");
      assert.equal(mapped.graphVersion, 3, "the stored version is untouched: opening is not a save");
      const store = f.runtime.useAppStore;
      store.setState({ ...panelState(mapped.graphNodes, mapped.graphEdges), activeSessionId: "session", activeSessionGraphVersion: mapped.graphVersion });
      // The converted graph is the baseline: reading it back (a reload, an undo) finds nothing left to move.
      const again = f.runtime.mapSessionToGraph({ ...stored, edges: [{ id: "e1", source: "a", target: "b", data: { sourceHandle: "source-right", targetHandle: mapped.graphEdges[0]!.targetHandle } }] } as never);
      assert.deepEqual(again.graphEdges, mapped.graphEdges);
    });
  });
});

describe("a template file carries inputCount and its slots", () => {
  const record = {
    id: "tpl_1", name: "Slots", description: "", source: "user", tags: [], version: 1, createdAt: 1, updatedAt: 1,
    graph: {
      nodes: [
        { id: "a", type: "imageNode", position: { x: 0, y: 0 }, data: { prompt: "a" } },
        { id: "b", type: "imageNode", position: { x: 300, y: 0 }, data: { prompt: "b", inputCount: 6 } },
      ],
      edges: [
        { id: "e1", source: "a", target: "b", sourceHandle: "source-right", targetHandle: "img1" },
        { id: "e2", source: "a", target: "b", sourceHandle: "source-right", targetHandle: "img3" },
      ],
    },
  };

  it("keeps the count and the slots across an export and an import", () => {
    const exported = buildTemplateFile(record as never);
    assert.equal(exported.graph.nodes[1]!.data?.inputCount, 6);
    assert.deepEqual(exported.graph.edges.map((entry) => entry.targetHandle), ["img1", "img3"]);
    const parsed = parseTemplateFile(JSON.parse(JSON.stringify(exported)) as never);
    assert.equal(parsed.graph.nodes[1]!.data?.inputCount, 6);
    assert.deepEqual(parsed.graph.edges.map((entry) => entry.targetHandle), ["img1", "img3"]);
    // Opening the file's graph leaves its slots where they are.
    const opened = normalizeTemplateGraph(parsed.graph as never);
    assert.deepEqual(opened.edges.map((entry) => entry.targetHandle), ["img1", "img3"]);
  });

  it("holds the count to 1..64 and leaves a non-image node without one", () => {
    const graphWith = (data: Record<string, unknown>, type = "imageNode") => buildTemplateFile({
      ...record, graph: { nodes: [{ id: "a", type, position: { x: 0, y: 0 }, data }], edges: [] },
    } as never);
    const countOf = (graph: ReturnType<typeof graphWith>) => graph.graph.nodes[0]!.data?.inputCount;
    assert.equal(countOf(graphWith({ inputCount: 1 })), 1);
    assert.equal(countOf(graphWith({ inputCount: 64 })), 64);
    for (const value of [0, 65, -1, 1.5, "6", null, undefined]) {
      assert.equal(countOf(graphWith({ inputCount: value })), undefined, String(value));
    }
    assert.equal(countOf(graphWith({ inputCount: 6 }, "imageSaveNode")), undefined, "only an image node draws slots");
    assert.equal(countOf(graphWith({ nodeType: "element-reference", inputCount: 6 }, "elementReferenceNode")), undefined);
  });
});

describe("a model change that lowers N asks before it cuts", () => {
  it("reads the model's own N and protects the slots beyond it", async () => {
    await withJobTrackingUi(async (f) => {
      const store = f.runtime.useAppStore;
      const node = imageNode("b", { provider: "oauth", model: "gpt-6-luna", inputCount: 6 });
      store.setState(panelState([imageNode("a", { provider: "oauth", model: "gpt-6-luna" }), node],
        [edge("e1", "a", "b", "img1"), edge("e2", "a", "b", "img6")]));
      assert.equal(f.runtime.nodeMaxImageInputs(store.getState(), node.data), 16);
      assert.equal(nodeMaxImageInputs(store.getState(), node.data, { model: "grok-imagine-image-2.0" }), 5);

      const detach = f.runtime.attachConfirmHost();
      try {
        // GPT 16 -> Grok 5 leaves img5 beyond the new model's slots: the ask names it, and a no changes nothing.
        const asking = f.runtime.confirmModelInputOverflow("b", { model: "grok-imagine-image-2.0" });
        assert.equal(store.getState().graphNodes[1]!.data.model, "gpt-6-luna", "the model is set only after the answer");
        const question = f.runtime.currentConfirm();
        assert.equal(question?.variant, "manage");
        assert.equal(question?.variant === "manage" ? question.kind : null, "dropImageInputs");
        assert.equal(question?.variant === "manage" ? question.subject : null, "img6", "the question names the slots it would cut");
        f.runtime.settleConfirm(false);
        assert.equal(await asking, false);
        assert.deepEqual(store.getState().graphEdges.map((entry) => entry.id), ["e1", "e2"], "a no keeps every edge");

        const agreed = f.runtime.confirmModelInputOverflow("b", { model: "grok-imagine-image-2.0" });
        f.runtime.settleConfirm(true);
        assert.equal(await agreed, true);
        // The pick the user agreed to, then the cut: exactly what the node's model select does.
        f.runtime.changeNodeModel("b", "grok-imagine-image-2.0");
        assert.equal(store.getState().graphNodes[1]!.data.model, "grok-imagine-image-2.0");
        f.runtime.cutOverflowInputs("b");
        assert.deepEqual(store.getState().graphEdges.map((entry) => entry.id), ["e1"], "the overflow edge goes");
        assert.equal(store.getState().graphNodes[1]!.data.inputCount, 5, "the stored count follows the model down");
      } finally { detach(); }
    });
  });

  it("refuses the ask when no dialog host is there to answer it", async () => {
    await withJobTrackingUi(async (f) => {
      const store = f.runtime.useAppStore;
      store.setState(panelState([imageNode("a", { provider: "oauth", model: "gpt-6-luna" }), imageNode("b", { provider: "oauth", model: "gpt-6-luna", inputCount: 6 })],
        [edge("e1", "a", "b", "img1"), edge("e2", "a", "b", "img6")]));
      assert.equal(await f.runtime.confirmModelInputOverflow("b", { model: "grok-imagine-image-2.0" }), false);
      assert.deepEqual(store.getState().graphEdges.map((entry) => entry.id), ["e1", "e2"]);
    });
  });

  it("asks nothing when the new model has room for every connected slot", async () => {
    await withJobTrackingUi(async (f) => {
      const store = f.runtime.useAppStore;
      store.setState(panelState([imageNode("a", { provider: "oauth", model: "gpt-6-luna" }), imageNode("b", { provider: "grok", model: "grok-imagine-image-2.0", inputCount: 3 })],
        [edge("e1", "a", "b", "img1"), edge("e2", "a", "b", "img3")]));
      const detach = f.runtime.attachConfirmHost();
      try {
        assert.equal(await f.runtime.confirmModelInputOverflow("b", { model: "gpt-6-luna" }), true);
        assert.equal(f.runtime.currentConfirm(), null, "no question without a slot to cut");
      } finally { detach(); }
    });
  });
});

describe("the fixture list names the models these tests pick", () => {
  it("carries the lanes the slots are read from", () => {
    assert.ok(CAPABILITIES.some((entry) => entry.lane === "oauth" && entry.model === "gpt-6-luna"));
    assert.ok(CAPABILITIES.some((entry) => entry.lane === "grok" && entry.model === "grok-imagine-image-2.0"));
  });
});
