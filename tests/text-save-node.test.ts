import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { build, stop } from "esbuild";
import { NODE_TYPE_REGISTRY, WORKFLOW_NODE_TYPES, workflowTypeOfCanvasNode } from "../shared/workflow/nodeTypes.ts";
import { assignInputPorts } from "../shared/workflow/edgePorts.ts";
import { canvasGraphToWorkflow } from "../shared/workflow/fromCanvas.ts";
import { validateWorkflow } from "../shared/workflow/validate.ts";
import { portableTemplateGraph } from "../lib/nodeTemplateFile.ts";
import { describeTemplateGraph, sessionGraphOfTemplate, workflowNodeKind, workflowTargets } from "../bin/lib/workflowGraph.ts";
import type { GraphEdge, GraphNode } from "../ui/src/store/storeTypes.ts";

type Ui = typeof import("../ui/src/lib/nodeStudioCatalog.ts") & typeof import("../ui/src/lib/nodePortCatalog.ts")
  & typeof import("../ui/src/lib/nodeCompatibility.ts") & typeof import("../ui/src/lib/nodeStudioGraph.ts")
  & typeof import("../ui/src/lib/workflowPrompt.ts") & typeof import("../ui/src/lib/nodeSaveText.ts")
  & typeof import("../ui/src/lib/nodeExecutionConsent.ts") & typeof import("../ui/src/lib/nodeRunPlan.ts")
  & typeof import("../ui/src/lib/dirtyPreview.ts") & typeof import("../ui/src/lib/nodeClipboard.ts")
  & typeof import("../ui/src/lib/templateSetupIssues.ts");

/** The canvas modules reach the app store, which reads Vite's `import.meta.env`: they are bundled for the browser the way the job-tracking fixture does it. */
async function loadUi(): Promise<Ui> {
  const memory = (): Storage => {
    const values = new Map<string, string>();
    return { get length() { return values.size; }, key: (index) => [...values.keys()][index] ?? null, getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => { values.set(key, String(value)); }, removeItem: (key) => { values.delete(key); }, clear: () => values.clear() };
  };
  Object.assign(globalThis, { localStorage: memory(), sessionStorage: memory() });
  try {
    const modules = ["nodeStudioCatalog", "nodePortCatalog", "nodeCompatibility", "nodeStudioGraph", "workflowPrompt", "nodeSaveText",
      "nodeExecutionConsent", "nodeRunPlan", "dirtyPreview", "nodeClipboard", "templateSetupIssues"];
    const result = await build({
      stdin: { resolveDir: fileURLToPath(new URL("../", import.meta.url)), contents: modules.map((name) => `export * from './ui/src/lib/${name}.ts';`).join("\n") },
      bundle: true, write: false, platform: "browser", format: "esm", logLevel: "silent",
      define: { "import.meta.env": '{"DEV":false,"PROD":true,"MODE":"production","BASE_URL":"/"}', "process.env.NODE_ENV": '"production"' },
    });
    return await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0]!.text).toString("base64")}`) as Ui;
  } finally { stop(); }
}
const {
  NODE_STUDIO_COMMANDS, resolveNodePort, canConnectPorts, buildPaletteInsertion, normalizeTemplateGraph, isTextSaveNode, promptNodeKind,
  workflowRenderer, savedPromptNodeData, savedNodeText, textSaveFileName, executionTargets, hasUpstreamNodes, upstreamNodeIds, previewTargets,
  copySelection, buildPaste, collectTemplateSetupIssues,
} = await loadUi();


const node = (id: string, type: string, data: Record<string, unknown> = {}, selected = false) =>
  ({ id, type, position: { x: 0, y: 0 }, data: { clientId: id, serverNodeId: null, parentServerNodeId: null, prompt: "", imageUrl: null, status: "empty", ...data }, selected }) as unknown as GraphNode;
const edge = (id: string, source: string, target: string, sourceHandle: string, targetHandle: string) =>
  ({ id, source, target, sourceHandle, targetHandle }) as GraphEdge;

const SENTENCE = "황혼의 항구, 젖은 부두 위로 번지는 주황빛 반사광";
/** text -> mpw -> (image, text-save): the graph this node was made for. */
const graph = () => ({
  nodes: [
    node("text", "textNode", { nodeType: "text-input", prompt: "항구의 저녁" }),
    node("mpw", "mpwNode", { nodeType: "mpw", mpwEnabled: true, workflowPhase: "ready", workflowOutput: SENTENCE }),
    node("gen", "imageNode", { provider: "grok", model: "grok-imagine-image-2.0" }),
    node("txt", "textSaveNode", { nodeType: "text-save" }),
  ],
  edges: [
    edge("e1", "text", "mpw", "prompt-out", "prompt-in"), edge("e2", "mpw", "gen", "prompt-out", "prompt-in"),
    edge("e3", "mpw", "txt", "prompt-out", "prompt-in"),
  ],
});

describe("the text-save node in the registry and the catalog", () => {
  it("is a workflow sink with one text input and no output, found by renderer or by data", () => {
    assert.ok((WORKFLOW_NODE_TYPES as readonly string[]).includes("text.save"));
    assert.deepEqual(NODE_TYPE_REGISTRY["text.save"].inputs, { prompt: { type: "text", many: false } });
    assert.deepEqual(NODE_TYPE_REGISTRY["text.save"].outputs, {});
    assert.equal(workflowTypeOfCanvasNode({ type: "textSaveNode" }), "text.save");
    assert.equal(workflowTypeOfCanvasNode({ type: "imageNode", data: { nodeType: "text-save" } }), "text.save");
    assert.equal(workflowRenderer(undefined, { nodeType: "text-save" }), "textSaveNode");
    assert.equal(workflowRenderer("textSaveNode", {}), "textSaveNode");
    assert.equal(promptNodeKind({ type: "textSaveNode", data: { nodeType: "text-save" } }), null, "it is not a prompt node");
    assert.ok(isTextSaveNode({ type: "textSaveNode" }) && isTextSaveNode({ data: { nodeType: "text-save" } }));
    assert.ok(!isTextSaveNode({ type: "imageSaveNode" }) && !isTextSaveNode(undefined));
  });

  it("is an output command taking one prompt input, with its words in all four locales", () => {
    const command = NODE_STUDIO_COMMANDS.find((entry) => entry.type === "text-save")!;
    assert.equal(command.category, "output");
    assert.deepEqual(command.inputPorts, [{ id: "prompt", type: "prompt" }]);
    assert.deepEqual(command.outputPorts, []);
    assert.deepEqual(command.createData(), { nodeType: "text-save" });
    const dictionary = (locale: string) => JSON.parse(readFileSync(`ui/src/i18n/${locale}.json`, "utf8")).node as Record<string, string>;
    assert.equal(dictionary("ko").saveText, "텍스트 저장");
    assert.equal(dictionary("ko").saveTextHint, "보기 · 복사 · .txt");
    assert.equal(dictionary("ko").textEmpty, "연결한 노드의 문장이 여기에 보입니다");
    for (const locale of ["ko", "en", "zh-Hans", "zh-Hant"]) {
      for (const key of ["saveText", "saveTextHint", "textEmpty", "textShown", "textCopy", "textSaveFile", "textCopied", "textChars"]) {
        assert.ok(dictionary(locale)[key], `${locale} node.${key}`);
      }
    }
  });
});

describe("connecting into a text-save node", () => {
  const { nodes, edges } = graph();
  const port = (id: string, handle: string, direction: "input" | "output") => resolveNodePort(nodes.find((entry) => entry.id === id)!, handle, direction)!;

  it("takes the prompt output of an MPW node and of a text node", () => {
    const target = port("txt", "prompt-in", "input");
    assert.equal(target.type, "prompt");
    assert.deepEqual(canConnectPorts(port("mpw", "prompt-out", "output"), target, { nodes, edges: [] }), { allowed: true });
    assert.deepEqual(canConnectPorts(port("text", "prompt-out", "output"), target, { nodes, edges: [] }), { allowed: true });
  });

  it("lets one prompt output feed a generation node and a text-save node together", () => {
    const without = edges.filter((entry) => entry.id !== "e3");
    assert.deepEqual(canConnectPorts(port("mpw", "prompt-out", "output"), port("txt", "prompt-in", "input"), { nodes, edges: without }), { allowed: true });
    const gen = edges.filter((entry) => entry.id !== "e2");
    assert.deepEqual(canConnectPorts(port("mpw", "prompt-out", "output"), port("gen", "prompt-in", "input"), { nodes, edges: gen }), { allowed: true });
  });

  it("refuses images, a second sentence, a repeat and a loop", () => {
    const target = port("txt", "prompt-in", "input");
    assert.equal(canConnectPorts(port("gen", "image-out", "output"), target, { nodes, edges: [] }).reason, "TYPE_MISMATCH");
    assert.equal(canConnectPorts(port("gen", "images-out", "output"), target, { nodes, edges: [] }).reason, "TYPE_MISMATCH");
    assert.equal(canConnectPorts(port("text", "prompt-out", "output"), target, { nodes, edges }).reason, "CARDINALITY");
    assert.equal(canConnectPorts(port("mpw", "prompt-out", "output"), target, { nodes, edges }).reason, "DUPLICATE_EDGE");
    assert.equal(resolveNodePort(nodes.find((entry) => entry.id === "txt")!, "prompt-out", "output"), null, "it has no output");
  });

  it("is inserted by a handle dropped on empty space, wired to its prompt input", () => {
    const source = port("mpw", "prompt-out", "output");
    const inserted = buildPaletteInsertion({ graph: { nodes, edges }, position: { x: 5, y: 6 }, sourcePort: source, commandType: "text-save" });
    const added = inserted.nodes.at(-1)!;
    assert.equal(added.type, "textSaveNode");
    assert.equal(added.data.nodeType, "text-save");
    const wire = inserted.edges.at(-1)!;
    assert.deepEqual([wire.source, wire.target, wire.sourceHandle, wire.targetHandle], ["mpw", added.id, "prompt-out", "prompt-in"]);
  });
});

describe("what a text-save node shows and saves", () => {
  const { nodes, edges } = graph();
  it("shows the last result of an MPW node, or the text of a text node, and nothing before a run", () => {
    assert.equal(savedNodeText("txt", nodes, edges), SENTENCE);
    const direct = [...nodes, node("txt2", "textSaveNode", { nodeType: "text-save" })];
    assert.equal(savedNodeText("txt2", direct, [...edges, edge("e4", "text", "txt2", "prompt-out", "prompt-in")]), "항구의 저녁");
    const idle = nodes.map((entry) => entry.id === "mpw" ? node("mpw", "mpwNode", { nodeType: "mpw" }) : entry);
    assert.equal(savedNodeText("txt", idle, edges), "");
    assert.equal(savedNodeText("txt", nodes, []), "", "no link, no sentence");
    assert.equal(savedNodeText("txt", nodes.map((entry) => entry.id === "mpw" ? node("mpw", "mpwNode", { nodeType: "mpw", workflowOutput: "  \n" }) : entry), edges), "");
  });

  it("names the file after the session title or, failing that, the node, without path or reserved characters", () => {
    assert.equal(textSaveFileName("묶음 저장", "txt"), "묶음 저장-txt.txt");
    assert.equal(textSaveFileName(undefined, "nc_ab12"), "HeiTuz-text-nc_ab12.txt");
    assert.equal(textSaveFileName("  ", "x"), "HeiTuz-text-x.txt");
    assert.equal(textSaveFileName("../a/b:c*?\"<>|\u0000d", "n/1"), "a b c d-n_1.txt");
    assert.equal(textSaveFileName("...hidden", "n"), "hidden-n.txt");
    assert.ok(textSaveFileName("가".repeat(200), "n".repeat(200)).length <= 60 + 1 + 40 + 4);
    assert.equal(textSaveFileName("", ""), "HeiTuz-text-node.txt");
  });
});

describe("a text-save node is never a step of a run", () => {
  const { nodes, edges } = graph();
  it("is no execution target, no upstream of anything and no preview target", () => {
    assert.deepEqual(executionTargets(nodes, false).map((entry) => entry.id), ["gen"]);
    assert.deepEqual(upstreamNodeIds(nodes, edges, "txt"), []);
    assert.deepEqual(upstreamNodeIds(nodes, edges, "gen"), []);
    assert.equal(hasUpstreamNodes(nodes, edges, "txt"), true, "its text comes from upstream, as for any node fed by a prompt");
    assert.deepEqual(previewTargets(nodes, edges), ["gen"]);
    assert.deepEqual(previewTargets(nodes.filter((entry) => entry.id !== "txt"), edges.filter((entry) => entry.id !== "e3")), ["gen"]);
  });

  it("maps to a workflow node that does not touch the ports of the others", () => {
    const { nodes: n, edges: e } = graph();
    const session = {
      nodes: n.map((entry) => ({ id: entry.id, x: 0, y: 0, type: entry.type, data: entry.data as Record<string, unknown> })),
      edges: e.map((entry) => ({ id: entry.id, source: entry.source, target: entry.target, data: { sourceHandle: entry.sourceHandle, targetHandle: entry.targetHandle } })),
    };
    const workflow = canvasGraphToWorkflow(session);
    assert.equal(workflow.nodes.find((entry) => entry.id === "txt")!.type, "text.save");
    assert.deepEqual(workflow.edges.map((entry) => [entry.from.node, entry.from.port, entry.to.node, entry.to.port, entry.index]), [
      ["text", "text", "mpw", "prompt", 0], ["mpw", "text", "gen", "prompt", 0], ["mpw", "text", "txt", "prompt", 0],
    ]);
    assert.deepEqual(validateWorkflow(workflow), { ok: true, issues: [] });
    const ports = assignInputPorts(n.map((entry) => ({ id: entry.id, type: entry.type, data: entry.data as Record<string, unknown> })),
      e.map((entry) => ({ id: entry.id, source: entry.source, target: entry.target, sourceHandle: entry.sourceHandle, targetHandle: entry.targetHandle })));
    assert.deepEqual(ports.get("e3"), { port: "prompt", index: 0 });
    const wrong = canvasGraphToWorkflow({ ...session, edges: [{ id: "bad", source: "gen", target: "txt", data: { sourceHandle: "image-out", targetHandle: "prompt-in" } }] });
    assert.equal(validateWorkflow(wrong).ok, false, "an image cannot feed it");
  });

  it("does not ask for setup the way a generator does", () => {
    const snapshot = { generator: { chatgpt: "disconnected", grok: "disconnected" }, mpw: { codex: "connected", claude: "connected", grok: "connected" }, defaultProvider: "oauth", defaultMpwEngine: "codex" } as never;
    const only = collectTemplateSetupIssues([node("txt", "textSaveNode", { nodeType: "text-save" })], [], snapshot);
    assert.deepEqual(only, []);
  });
});

describe("a text-save node survives copy, paste and templates", () => {
  const { nodes, edges } = graph();
  it("is copied with its link to a prompt node and pasted as a text-save node of its own", () => {
    const selected = nodes.map((entry) => ({ ...entry, selected: entry.id === "mpw" || entry.id === "txt" }));
    const clip = copySelection({ nodes: selected, edges })!;
    assert.deepEqual(clip.nodes.map((entry) => [entry.id, entry.type, entry.data.nodeType ?? null]), [["mpw", "mpwNode", "mpw"], ["txt", "textSaveNode", "text-save"]]);
    assert.deepEqual(clip.edges.map((entry) => entry.id), ["e3"]);
    let counter = 0;
    const pasted = buildPaste({ nodes, edges }, clip, () => `p${++counter}`, { x: 40, y: 40 });
    const copy = pasted.nodes.find((entry) => entry.id === "p2")!;
    assert.deepEqual([copy.type, copy.data.nodeType, copy.data.clientId], ["textSaveNode", "text-save", "p2"]);
    const wire = pasted.edges.find((entry) => entry.source === "p1")!;
    assert.deepEqual([wire.target, wire.sourceHandle, wire.targetHandle], ["p2", "prompt-out", "prompt-in"]);
  });

  it("is saved into a template and opened again as a text-save node, keeping its wiring", () => {
    const portable = portableTemplateGraph({
      nodes: nodes.map((entry) => ({ id: entry.id, type: entry.type, position: entry.position, data: { ...entry.data, status: "ready", workflowOutput: SENTENCE } })),
      edges: edges.map((entry) => ({ id: entry.id, source: entry.source, target: entry.target, sourceHandle: entry.sourceHandle, targetHandle: entry.targetHandle })),
    }, "strict");
    const saved = portable.nodes.find((entry) => entry.id === "txt")!;
    assert.deepEqual([saved.type, saved.data.nodeType, saved.data.status], ["textSaveNode", "text-save", "idle"]);
    assert.equal(JSON.stringify(portable).includes(SENTENCE), false, "the shown sentence is not part of a template");
    const opened = normalizeTemplateGraph(portable as never);
    const txt = opened.nodes.find((entry) => entry.id === "txt")!;
    assert.deepEqual([txt.type, txt.data.nodeType, txt.data.status], ["textSaveNode", "text-save", "empty"]);
    assert.deepEqual(opened.edges.find((entry) => entry.id === "e3"), edge("e3", "mpw", "txt", "prompt-out", "prompt-in"));
    // A file whose node has only the renderer type still opens as one.
    const bare = portableTemplateGraph({ nodes: [{ id: "t", type: "textSaveNode", position: { x: 0, y: 0 }, data: {} }], edges: [] }, "strict");
    assert.equal(bare.nodes[0]!.type, "textSaveNode");
    assert.equal(normalizeTemplateGraph(bare as never).nodes[0]!.data.nodeType, "text-save");
  });

  it("keeps its type through the saved data of a node", () => {
    const saved = savedPromptNodeData(node("txt", "textSaveNode", { nodeType: "text-save" }).data);
    assert.equal(saved.nodeType, "text-save");
    assert.equal(workflowRenderer(undefined, saved), "textSaveNode");
  });
});

describe("the workflow command line ignores a text-save node", () => {
  const template = (withText: boolean) => ({
    nodes: [
      { id: "n_text", type: "textNode", position: { x: 0, y: 0 }, data: { prompt: "a harbour" } },
      { id: "n_mpw", type: "mpwNode", position: { x: 200, y: 0 }, data: { mpwEnabled: true } },
      { id: "n_a", type: "imageNode", position: { x: 400, y: 0 }, data: { provider: "grok", model: "grok-imagine-image", n: 8 } },
      { id: "n_b", type: "imageNode", position: { x: 400, y: 200 }, data: { provider: "grok", model: "grok-imagine-image", n: 2 } },
      { id: "n_save", type: "imageSaveNode", position: { x: 600, y: 0 }, data: { nodeType: "image-save" } },
      ...(withText ? [{ id: "n_txt", type: "textSaveNode", position: { x: 400, y: 400 }, data: { nodeType: "text-save" } }] : []),
    ],
    edges: [
      { id: "e1", source: "n_text", target: "n_mpw", sourceHandle: "output", targetHandle: "input" },
      { id: "e2", source: "n_mpw", target: "n_a", sourceHandle: "output", targetHandle: "input" },
      { id: "e3", source: "n_a", target: "n_b", sourceHandle: "output", targetHandle: "input" },
      { id: "e4", source: "n_b", target: "n_save", sourceHandle: "output", targetHandle: "input" },
      ...(withText ? [{ id: "e5", source: "n_mpw", target: "n_txt", sourceHandle: "output", targetHandle: "input" }] : []),
    ],
  });

  it("keeps the target, the image nodes and the prompt nodes of the graph without it", () => {
    assert.equal(workflowNodeKind({ type: "textSaveNode" }), "textSave");
    assert.equal(workflowNodeKind({ type: "imageNode", data: { nodeType: "text-save" } }), "textSave");
    const base = sessionGraphOfTemplate(template(false)), withText = sessionGraphOfTemplate(template(true));
    assert.deepEqual(workflowTargets(base), ["n_b"]);
    assert.deepEqual(workflowTargets(withText), ["n_b"]);
    const textNode = withText.nodes.find((entry) => entry.id === "n_txt")!;
    assert.equal(textNode.data.nodeType, "text-save");
    assert.deepEqual(withText.edges.find((entry) => entry.id === "e5")!.data, { sourceHandle: "prompt-out", targetHandle: "prompt-in" });
    const a = describeTemplateGraph(template(false)), b = describeTemplateGraph(template(true));
    assert.deepEqual({ ...b, nodes: a.nodes }, a, "only the node count differs");
    assert.equal(b.nodes, a.nodes + 1);
  });
});
