import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { build, stop } from "esbuild";
import { NODE_TYPE_REGISTRY, workflowTypeOfCanvasNode } from "../shared/workflow/nodeTypes.ts";
import { assignInputPorts } from "../shared/workflow/edgePorts.ts";
import { canvasGraphToWorkflow } from "../shared/workflow/fromCanvas.ts";
import { validateWorkflow } from "../shared/workflow/validate.ts";
import { videoNodeCheck } from "../shared/workflow/videoNode.ts";
import { portableTemplateGraph } from "../lib/nodeTemplateFile.ts";
import { sessionGraphOfTemplate, workflowNodeKind, workflowTargets } from "../bin/lib/workflowGraph.ts";
import type { GraphEdge, GraphNode } from "../ui/src/store/storeTypes.ts";

type Ui = typeof import("../ui/src/lib/nodeStudioCatalog.ts") & typeof import("../ui/src/lib/nodePortCatalog.ts")
  & typeof import("../ui/src/lib/nodeCompatibility.ts") & typeof import("../ui/src/lib/nodeStudioGraph.ts")
  & typeof import("../ui/src/lib/workflowPrompt.ts") & typeof import("../ui/src/lib/grokVideoNode.ts")
  & typeof import("../ui/src/lib/nodeExecutionConsent.ts") & typeof import("../ui/src/lib/nodeRunPlan.ts")
  & typeof import("../ui/src/lib/dirtyPreview.ts") & typeof import("../ui/src/lib/templateSetupIssues.ts");

/** The canvas modules reach the app store, which reads Vite's `import.meta.env`: they are bundled for the browser as the text-save test does. */
async function loadUi(): Promise<Ui> {
  const memory = (): Storage => {
    const values = new Map<string, string>();
    return { get length() { return values.size; }, key: (index) => [...values.keys()][index] ?? null, getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => { values.set(key, String(value)); }, removeItem: (key) => { values.delete(key); }, clear: () => values.clear() };
  };
  Object.assign(globalThis, { localStorage: memory(), sessionStorage: memory() });
  try {
    const modules = ["nodeStudioCatalog", "nodePortCatalog", "nodeCompatibility", "nodeStudioGraph", "workflowPrompt", "grokVideoNode",
      "nodeExecutionConsent", "nodeRunPlan", "dirtyPreview", "templateSetupIssues"];
    const result = await build({
      stdin: { resolveDir: fileURLToPath(new URL("../", import.meta.url)), contents: modules.map((name) => `export * from './ui/src/lib/${name}.ts';`).join("\n") },
      bundle: true, write: false, platform: "browser", format: "esm", logLevel: "silent",
      define: { "import.meta.env": '{"DEV":false,"PROD":true,"MODE":"production","BASE_URL":"/"}', "process.env.NODE_ENV": '"production"' },
    });
    return await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0]!.text).toString("base64")}`) as Ui;
  } finally { stop(); }
}
const {
  NODE_STUDIO_COMMANDS, resolveNodePort, canConnectPorts, buildPaletteInsertion, isVideoGenerateNode, workflowRenderer, buildVideoNodeRequest, missingImageInputs,
  videoSlotCount, executionTargets, previewTargets, collectTemplateSetupIssues,
} = await loadUi();

const node = (id: string, type: string, data: Record<string, unknown> = {}) =>
  ({ id, type, position: { x: 0, y: 0 }, data: { clientId: id, serverNodeId: null, parentServerNodeId: null, prompt: "", imageUrl: null, status: "empty", ...data } }) as unknown as GraphNode;
const edge = (id: string, source: string, target: string, sourceHandle: string, targetHandle: string) =>
  ({ id, source, target, sourceHandle, targetHandle }) as GraphEdge;
const ids = { requestId: "vid_1", sessionId: "s_1" };

/** text -> video, with two generated images in img1 and img2. */
const graph = (videoData: Record<string, unknown> = {}) => ({
  nodes: [
    node("text", "textNode", { nodeType: "text-input", prompt: "a lighthouse at dusk, slow dolly in" }),
    node("a", "imageNode", { imageUrl: "/generated/a.png" }),
    node("b", "imageNode", { imageUrl: "/generated/b%20c.png" }),
    node("vid", "videoNode", { nodeType: "video-generate", ...videoData }),
  ],
  edges: [
    edge("e1", "text", "vid", "prompt-out", "prompt-in"),
    edge("e2", "b", "vid", "image-out", "img2"),
    edge("e3", "a", "vid", "image-out", "img1"),
  ],
});

describe("the video node in the shared contract", () => {
  it("is its own registry type, found from the renderer or the stored node type", () => {
    assert.equal(NODE_TYPE_REGISTRY["video.generate"].renderer, "videoNode");
    assert.equal(workflowTypeOfCanvasNode({ type: "videoNode" }), "video.generate");
    assert.equal(workflowTypeOfCanvasNode({ data: { nodeType: "video-generate" } }), "video.generate");
    assert.equal(workflowRenderer(undefined, { nodeType: "video-generate" }), "videoNode");
  });

  it("takes every image edge as a reference in slot order, and the text edge as its prompt", () => {
    const { nodes, edges } = graph();
    const ports = assignInputPorts(nodes, edges);
    assert.deepEqual(ports.get("e1"), { port: "prompt", index: 0 });
    assert.deepEqual(ports.get("e3"), { port: "refs", index: 0 });
    assert.deepEqual(ports.get("e2"), { port: "refs", index: 1 });
  });

  it("saves its options as parameters and its result as run data only", () => {
    const { nodes, edges } = graph({ videoImageRole: "reference", videoDuration: 8, videoResolution: "480p", video: { duration: 8 }, imageUrl: "/generated/v.mp4" });
    const workflow = canvasGraphToWorkflow({ nodes: nodes.map((n) => ({ id: n.id, type: n.type, x: 0, y: 0, data: n.data })), edges: edges.map((e) => ({ id: e.id, source: e.source, target: e.target, data: { sourceHandle: e.sourceHandle, targetHandle: e.targetHandle } })) } as never);
    const saved = workflow.nodes.find((entry) => entry.id === "vid")!;
    assert.equal(saved.type, "video.generate");
    assert.equal(saved.params.videoDuration, 8);
    assert.equal(saved.params.videoResolution, "480p");
    assert.equal("video" in saved.params, false);
    assert.equal("imageUrl" in saved.params, false);
    assert.equal(validateWorkflow(workflow, { capabilityCheck: videoNodeCheck }).ok, true);
  });

  it("refuses two first frames and 1080p references through the run check", () => {
    const { nodes, edges } = graph({ videoImageRole: "start" });
    const toWorkflow = (data: Record<string, unknown>) => canvasGraphToWorkflow({
      nodes: nodes.map((n) => ({ id: n.id, type: n.type, x: 0, y: 0, data: n.id === "vid" ? { ...n.data, ...data } : n.data })),
      edges: edges.map((e) => ({ id: e.id, source: e.source, target: e.target, data: { sourceHandle: e.sourceHandle, targetHandle: e.targetHandle } })),
    } as never);
    assert.equal(validateWorkflow(toWorkflow({}), { capabilityCheck: videoNodeCheck }).ok, false);
    assert.equal(validateWorkflow(toWorkflow({ videoImageRole: "reference", videoResolution: "1080p" }), { capabilityCheck: videoNodeCheck }).ok, false);
    assert.equal(validateWorkflow(toWorkflow({ videoImageRole: "reference", videoResolution: "720p" }), { capabilityCheck: videoNodeCheck }).ok, true);
  });
});

describe("the video node request", () => {
  it("sends references by generated filename in slot order with the node's own options", () => {
    const { nodes, edges } = graph({ videoImageRole: "reference", videoDuration: 10, videoAspectRatio: "9:16" });
    const built = buildVideoNodeRequest(nodes, edges, "vid", ids);
    assert.equal(built.ok, true);
    if (!built.ok) return;
    assert.equal(built.mode, "reference-to-video");
    assert.deepEqual(built.request.referenceFilenames, ["a.png", "b c.png"]);
    assert.equal(built.request.duration, 10);
    assert.equal(built.request.aspectRatio, "9:16");
    assert.equal(built.request.provider, "grok");
    assert.equal(built.request.prompt, "a lighthouse at dusk, slow dolly in");
    assert.equal(built.request.clientNodeId, "vid");
  });

  it("animates one image as the first frame, and makes a text video with none", () => {
    const { nodes, edges } = graph();
    const one = buildVideoNodeRequest(nodes, edges.filter((e) => e.id !== "e2"), "vid", ids);
    assert.ok(one.ok && one.mode === "image-to-video" && one.request.sourceFilename === "a.png" && !one.request.referenceFilenames);
    const none = buildVideoNodeRequest(nodes, edges.filter((e) => e.id === "e1"), "vid", ids);
    assert.ok(none.ok && none.mode === "text-to-video" && !none.request.sourceFilename);
  });

  it("names what keeps it from running", () => {
    const { nodes, edges } = graph();
    const reason = (n: GraphNode[], e: GraphEdge[]) => { const r = buildVideoNodeRequest(n, e, "vid", ids); return r.ok === false ? r.reason : null; };
    assert.equal(reason(nodes, edges), "startFrameCount", "two images with the first-frame role");
    assert.equal(reason(nodes, []), "prompt");
    const mpw = [...nodes.filter((n) => n.id !== "text"), node("text", "mpwNode", { nodeType: "mpw" })];
    assert.equal(reason(mpw, edges.filter((e) => e.id !== "e2")), "mpwNotRun");
    const empty = nodes.map((n) => n.id === "a" ? node("a", "imageNode") : n);
    assert.equal(reason(empty, edges.filter((e) => e.id !== "e2")), "imageMissing");
    const element = [...nodes, node("el", "elementReferenceNode", { nodeType: "element-reference" })];
    assert.equal(reason(element, [edges[0]!, edge("e4", "el", "vid", "refs", "img1")]), "elementMissing", "an image-load node with no element is named, not refused as a kind");
  });

  it("lists the wired image nodes that have no result yet, in slot order, each once", () => {
    const { nodes, edges } = graph();
    assert.deepEqual(missingImageInputs(nodes, edges, "vid"), [], "both images have results");
    const empty = nodes.map((n) => n.id === "a" || n.id === "b" ? node(n.id, "imageNode") : n);
    assert.deepEqual(missingImageInputs(empty, edges, "vid"), ["a", "b"]);
    assert.deepEqual(missingImageInputs(empty, [...edges, edge("e9", "a", "vid", "image-out", "img3")], "vid"), ["a", "b"], "one node in two slots runs once");
  });

  it("draws one slot for a first frame and up to the reference limit otherwise, never below a connected slot", () => {
    const { nodes, edges } = graph();
    const vid = (data: Record<string, unknown>) => node("vid", "videoNode", { nodeType: "video-generate", ...data });
    assert.equal(videoSlotCount(vid({ videoImageRole: "start" }), []), 1);
    assert.equal(videoSlotCount(vid({ videoImageRole: "reference", inputCount: 4 }), []), 4);
    assert.equal(videoSlotCount(vid({ videoImageRole: "reference", inputCount: 99 }), []), 14);
    assert.equal(videoSlotCount(vid({ videoImageRole: "start" }), edges), 2, "a connected img2 stays drawn");
    assert.ok(nodes.length > 0);
  });
});

describe("the video node on the canvas", () => {
  it("is a subscription generate command whose palette insertion makes a video node on img1", () => {
    const command = NODE_STUDIO_COMMANDS.find((entry) => entry.type === "video-generate");
    assert.ok(command && command.category === "generate" && command.billing === "subscription");
    const source = { nodeId: "a", handleId: "image-out", logicalPortId: "image", equivalentHandleIds: ["image-out"], direction: "output", type: "image", acceptsMany: true } as const;
    const inserted = buildPaletteInsertion({ graph: { nodes: [node("a", "imageNode")], edges: [] }, position: { x: 0, y: 0 }, sourcePort: source as never, commandType: "video-generate" });
    const added = inserted.nodes.at(-1)!;
    assert.equal(added.type, "videoNode");
    assert.equal(added.data.nodeType, "video-generate");
    assert.equal(inserted.edges.at(-1)!.targetHandle, "img1");
  });

  it("takes a prompt and generated images, but not a batch", () => {
    const { nodes } = graph();
    const vid = nodes.find((n) => n.id === "vid")!;
    assert.equal(resolveNodePort(vid, "prompt-in", "input")?.type, "prompt");
    assert.equal(resolveNodePort(vid, "img3", "input")?.type, "image");
    const port = (id: string, handle: string, direction: "input" | "output") => resolveNodePort(nodes.find((n) => n.id === id)!, handle, direction)!;
    assert.deepEqual(canConnectPorts(port("a", "image-out", "output"), port("vid", "img1", "input"), { nodes, edges: [] }), { allowed: true });
    assert.equal(canConnectPorts(port("a", "images-out", "output"), port("vid", "img1", "input"), { nodes, edges: [] }).allowed, false);
  });

  it("is never an image run target or a dirty preview", () => {
    const { nodes, edges } = graph();
    assert.ok(isVideoGenerateNode(nodes.find((n) => n.id === "vid")));
    assert.deepEqual(executionTargets(nodes, false).map((entry) => entry.id), ["a", "b"]);
    const prompted = nodes.map((n) => n.id === "a" || n.id === "b" ? { ...n, data: { ...n.data, prompt: "still" } } : n);
    assert.deepEqual(previewTargets(prompted, edges).sort(), ["a", "b"]);
  });

  it("asks for the Grok account in template setup, whatever the default lane", () => {
    const snapshot = { generator: { chatgpt: "connected", grok: "disconnected" }, mpw: { codex: "connected", claude: "connected", grok: "connected" }, defaultProvider: "oauth", defaultMpwEngine: "codex" } as never;
    const issues = collectTemplateSetupIssues([node("vid", "videoNode", { nodeType: "video-generate", prompt: "waves" })], [], snapshot);
    assert.deepEqual(issues.map((issue) => [issue.kind, "account" in issue ? issue.account : null]), [["accountOffline", "grok"]]);
  });
});

describe("the video node in templates and the CLI", () => {
  it("keeps its options and slot count through a portable template, and drops its result", () => {
    const portable = portableTemplateGraph({ nodes: [{ id: "v", type: "videoNode", position: { x: 0, y: 0 }, data: {
      nodeType: "video-generate", prompt: "waves", videoDuration: 12, videoResolution: "720p", videoAspectRatio: "16:9", videoImageRole: "reference", inputCount: 3, imageUrl: "/generated/x.mp4",
    } }], edges: [] }, "strict");
    const saved = portable.nodes[0]!;
    assert.equal(saved.type, "videoNode");
    assert.equal(saved.data.videoDuration, 12);
    assert.equal(saved.data.videoImageRole, "reference");
    assert.equal(saved.data.inputCount, 3);
    assert.equal("imageUrl" in saved.data, false);
  });

  it("is a video kind for the CLI and never its run target", () => {
    assert.equal(workflowNodeKind({ type: "videoNode", data: {} }), "video");
    const session = sessionGraphOfTemplate({ nodes: [
      { id: "g", type: "imageNode", position: { x: 0, y: 0 }, data: { prompt: "x" } },
      { id: "v", type: "videoNode", position: { x: 0, y: 0 }, data: { nodeType: "video-generate", prompt: "y" } },
    ], edges: [] } as never);
    assert.equal(session.nodes.find((n) => n.id === "v")!.data.nodeType, "video-generate");
    assert.deepEqual(workflowTargets(session), ["g"]);
  });
});
