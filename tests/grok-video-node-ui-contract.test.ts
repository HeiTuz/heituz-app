import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { build, stop } from "esbuild";
import { portableTemplateGraph } from "../lib/nodeTemplateFile.ts";
import type { GraphEdge, GraphNode } from "../ui/src/store/storeTypes.ts";

type Ui = typeof import("../ui/src/lib/nodeStudioCatalog.ts") & typeof import("../ui/src/lib/nodePortCatalog.ts")
  & typeof import("../ui/src/lib/nodeCompatibility.ts") & typeof import("../ui/src/lib/nodeStudioGraph.ts")
  & typeof import("../ui/src/lib/workflowPrompt.ts") & typeof import("../ui/src/lib/nodeExecutionConsent.ts")
  & typeof import("../ui/src/lib/nodeRunPlan.ts") & typeof import("../ui/src/lib/dirtyPreview.ts")
  & typeof import("../ui/src/lib/nodeClipboard.ts") & typeof import("../ui/src/lib/videoNodeMessages.ts") & typeof import("../ui/src/lib/videoNodeKind.ts");

/** The canvas modules reach the app store, which reads Vite's `import.meta.env`: they are bundled for the browser, as tests/text-save-node.test.ts does. */
async function loadUi(): Promise<Ui> {
  const memory = (): Storage => {
    const values = new Map<string, string>();
    return { get length() { return values.size; }, key: (index) => [...values.keys()][index] ?? null, getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => { values.set(key, String(value)); }, removeItem: (key) => { values.delete(key); }, clear: () => values.clear() };
  };
  Object.assign(globalThis, { localStorage: memory(), sessionStorage: memory() });
  try {
    const modules = ["nodeStudioCatalog", "nodePortCatalog", "nodeCompatibility", "nodeStudioGraph", "workflowPrompt", "nodeExecutionConsent",
      "nodeRunPlan", "dirtyPreview", "nodeClipboard", "videoNodeMessages", "videoNodeKind"];
    const result = await build({
      stdin: { resolveDir: fileURLToPath(new URL("../", import.meta.url)), contents: modules.map((name) => `export * from './ui/src/lib/${name}.ts';`).join("\n") },
      bundle: true, write: false, platform: "browser", format: "esm", logLevel: "silent",
      define: { "import.meta.env": '{"DEV":false,"PROD":true,"MODE":"production","BASE_URL":"/"}', "process.env.NODE_ENV": '"production"' },
    });
    return await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0]!.text).toString("base64")}`) as Ui;
  } finally { stop(); }
}
const {
  NODE_STUDIO_COMMANDS, resolveNodePort, canConnectPorts, buildPaletteInsertion, normalizeTemplateGraph, workflowRenderer, executionTargets, hasUpstreamNodes,
  upstreamNodeIds, previewTargets, sidebarCommandInsertion, copySelection, buildPaste, videoFailureText, isVideoNode,
} = await loadUi();

const node = (id: string, type: string, data: Record<string, unknown> = {}, selected = false) =>
  ({ id, type, position: { x: 0, y: 0 }, data: { clientId: id, serverNodeId: null, parentServerNodeId: null, prompt: "", imageUrl: null, status: "empty", ...data }, selected }) as unknown as GraphNode;
const edge = (id: string, source: string, target: string, sourceHandle: string, targetHandle: string) =>
  ({ id, source, target, sourceHandle, targetHandle }) as GraphEdge;
const VIDEO = { nodeType: "video-generate", videoResolution: "720p", videoAspectRatio: "16:9", videoDuration: 9, videoImageRole: "reference", inputCount: 3 };
const nodes = () => [node("text", "textNode", { nodeType: "text-input", prompt: "x" }), node("gen", "imageNode", { imageUrl: "/generated/g.png", serverNodeId: "g" }),
  node("vid", "videoNode", { ...VIDEO, imageUrl: "/generated/v.mp4", serverNodeId: "v", video: { duration: 9 }, status: "ready" }),
  node("save", "imageSaveNode", { nodeType: "image-save" })];
const edges = () => [edge("e1", "text", "vid", "prompt-out", "prompt-in"), edge("e2", "gen", "vid", "image-out", "img1")];

describe("the Grok Video node on the canvas", () => {
  it("is in the node list as a generation node with a prompt and an image input and a video output", () => {
    const command = NODE_STUDIO_COMMANDS.find((entry) => entry.type === "video-generate")!;
    assert.equal(command.category, "generate");
    assert.deepEqual(command.inputPorts.map((port) => port.type), ["prompt", "image"]);
    assert.deepEqual(command.outputPorts.map((port) => port.type), ["video"]);
    assert.deepEqual(command.createData(), { nodeType: "video-generate" });
    assert.equal(sidebarCommandInsertion("video-generate"), "palette", "it is added as its own node, not as a root image node");
  });

  it("a palette insert dropped from an image output lands the image on img1 and from a text output on the prompt socket", () => {
    const base = { graph: { nodes: [node("gen", "imageNode")], edges: [] as GraphEdge[] }, position: { x: 0, y: 0 }, commandType: "video-generate" };
    const fromImage = buildPaletteInsertion({ ...base, sourcePort: resolveNodePort(node("gen", "imageNode"), "image-out", "output")! });
    const added = fromImage.nodes.find((entry) => entry.id !== "gen")!;
    assert.deepEqual([added.type, added.data.nodeType], ["videoNode", "video-generate"]);
    assert.equal(fromImage.edges[0]!.targetHandle, "img1");
    const fromText = buildPaletteInsertion({ ...base, graph: { nodes: [node("t", "textNode", { nodeType: "text-input" })], edges: [] }, sourcePort: resolveNodePort(node("t", "textNode", { nodeType: "text-input" }), "prompt-out", "output")! });
    assert.equal(fromText.edges[0]!.targetHandle, "prompt-in");
  });

  it("connects: text to prompt-in, single images to numbered sockets; the video output reaches no image or save input", () => {
    const all = nodes();
    const vid = all[2]!;
    const port = (n: GraphNode, handle: string, dir: "input" | "output") => resolveNodePort(n, handle, dir)!;
    const graph = { nodes: all, edges: [] as GraphEdge[] };
    assert.equal(canConnectPorts(port(all[0]!, "prompt-out", "output"), port(vid, "prompt-in", "input"), graph).allowed, true);
    assert.equal(canConnectPorts(port(all[1]!, "image-out", "output"), port(vid, "img4", "input"), graph).allowed, true);
    assert.equal(canConnectPorts(port(all[1]!, "images-out", "output"), port(vid, "img1", "input"), graph).allowed, false, "a batch is not one image");
    assert.equal(canConnectPorts(port(vid, "video-out", "output"), port(all[3]!, "images-in", "input"), graph).allowed, false, "a clip never reaches the image save node");
    assert.equal(canConnectPorts(port(vid, "video-out", "output"), port(all[1]!, "img1", "input"), graph).allowed, false, "nor an image input");
    assert.equal(canConnectPorts(port(vid, "video-out", "output"), port(all[0]!, "prompt-in", "input") ?? port(all[1]!, "prompt-in", "input"), graph).allowed, false);
    const taken = { nodes: all, edges: [edge("e0", "text", "vid", "prompt-out", "prompt-in")] };
    assert.equal(canConnectPorts(port(all[0]!, "prompt-out", "output"), port(vid, "prompt-in", "input"), taken).allowed, false, "one prompt only");
  });

  it("is a video node by renderer or data alone, and the image run never takes it", () => {
    assert.equal(workflowRenderer(undefined, { nodeType: "video-generate" }), "videoNode");
    assert.equal(workflowRenderer("videoNode", {}), "videoNode");
    assert.equal(isVideoNode(nodes()[2]), true);
    assert.deepEqual(executionTargets(nodes(), false).map((entry) => entry.id), ["gen"]);
    assert.deepEqual(executionTargets([nodes()[2]!], false), []);
    assert.deepEqual(previewTargets(nodes(), edges()), ["gen"]);
    assert.deepEqual(upstreamNodeIds(nodes(), edges(), "vid").includes("vid"), false);
    assert.equal(hasUpstreamNodes(nodes(), edges(), "gen"), false, "an image feeding a video has nothing upstream of its own");
  });

  it("is saved into a template without its clip, and opens as a video node with the same settings and wiring", () => {
    const portable = portableTemplateGraph({
      nodes: nodes().map((entry) => ({ id: entry.id, type: entry.type, position: entry.position, data: { ...entry.data } })),
      edges: edges().map((entry) => ({ id: entry.id, source: entry.source, target: entry.target, sourceHandle: entry.sourceHandle, targetHandle: entry.targetHandle })),
    }, "strict");
    const saved = portable.nodes.find((entry) => entry.id === "vid")!;
    assert.equal(saved.type, "videoNode");
    assert.deepEqual({ ...saved.data }, { nodeType: "video-generate", prompt: "", videoResolution: "720p", videoAspectRatio: "16:9", videoDuration: 9, videoImageRole: "reference", inputCount: 3, status: "idle" });
    assert.equal(JSON.stringify(portable).includes("v.mp4"), false, "the clip is a result, not part of a template");
    const opened = normalizeTemplateGraph(portable as never);
    const vid = opened.nodes.find((entry) => entry.id === "vid")!;
    assert.deepEqual([vid.type, vid.data.nodeType, vid.data.status, vid.data.videoDuration, vid.data.imageUrl], ["videoNode", "video-generate", "empty", 9, null]);
    assert.equal(opened.edges.find((entry) => entry.id === "e2")!.targetHandle, "img1");
    const bad = portableTemplateGraph({ nodes: [{ id: "v", type: "videoNode", position: { x: 0, y: 0 }, data: { videoDuration: 99, videoResolution: "4k" } }], edges: [] }, "lenient");
    assert.equal(bad.nodes[0]!.data.videoDuration, undefined, "a setting outside the shared limits is not carried into a file");
  });

  it("a copy of the node keeps its settings and drops its clip and request", () => {
    const selected = nodes().map((entry) => entry.id === "vid" ? { ...entry, selected: true, data: { ...entry.data, pendingRequestId: "vid_1", recoveryRequestId: "vid_0" } } : entry);
    const clip = copySelection({ nodes: selected, edges: edges() })!;
    let count = 0;
    const pasted = buildPaste({ nodes: selected, edges: edges() }, clip, () => `copy${++count}`, { x: 40, y: 40 });
    const clone = pasted.nodes.find((entry) => entry.id.startsWith("copy"))!;
    assert.notEqual(clone.id, "vid");
    assert.equal(clone.type, "videoNode");
    assert.deepEqual([clone.data.videoDuration, clone.data.videoImageRole, clone.data.imageUrl, clone.data.status], [9, "reference", null, "empty"]);
    assert.equal(clone.data.pendingRequestId ?? null, null);
    assert.equal(clone.data.recoveryRequestId ?? null, null);
    assert.equal(clone.data.serverNodeId ?? null, null);
  });

  it("every reason a node can be stopped for has words", () => {
    for (const reason of ["prompt", "promptSource", "mpwNotRun", "imageMissing", "splitNotRun", "notImage", "batchOutput", "elementMissing", "elementUnresolved", "mixedInputs", "videoOutput", "resolution", "aspectRatio", "duration",
      "imageRole", "startFrameCount", "referenceCount", "referenceResolution"] as const) {
      const text = videoFailureText(reason, 2);
      assert.ok(text && !text.startsWith("videoNode."), reason);
    }
    assert.match(videoFailureText("imageMissing", 2), /img2/);
  });
});

describe("the video node's words and files", () => {
  const locales = ["en", "ko", "zh-Hans", "zh-Hant"].map((name) => JSON.parse(readFileSync(`ui/src/i18n/${name}.json`, "utf8")) as Record<string, any>);
  const used = new Set<string>();
  for (const file of ["ui/src/components/node-canvas/VideoNode.tsx", "ui/src/components/node-canvas/VideoNodeResult.tsx", "ui/src/lib/videoNodeMessages.ts",
    "ui/src/store/storeVideoNodeImpl.ts", "ui/src/store/storeNodeRunPlan.ts", "ui/src/store/storeNodeGenImpl.ts", "ui/src/lib/videoNodeEdit.ts",
    "ui/src/components/node-canvas/useConfirmedNodeBatchRun.ts"]) {
    for (const match of readFileSync(file, "utf8").matchAll(/\bt\("(videoNode\.[A-Za-z.]+)"/g)) used.add(match[1]!);
  }
  const lookup = (dictionary: Record<string, any>, key: string): unknown => key.split(".").reduce<any>((value, part) => value?.[part], dictionary);

  it("every key the node uses is written in all four languages with the same placeholders", () => {
    assert.ok(used.size > 30);
    for (const key of used) {
      const placeholders = locales.map((dictionary) => {
        const value = lookup(dictionary, key);
        assert.equal(typeof value === "string" && value.length > 0, true, key);
        return [...String(value).matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort().join(",");
      });
      assert.equal(new Set(placeholders).size, 1, key);
    }
    for (const dictionary of locales) assert.equal(typeof lookup(dictionary, "nodeStudio.commands.video-generate.label"), "string");
  });

  it("stays in small files and adds no corner radius of its own", () => {
    for (const file of ["shared/workflow/videoNode.ts", "ui/src/components/node-canvas/VideoNode.tsx", "ui/src/components/node-canvas/VideoNodeResult.tsx",
      "ui/src/lib/grokVideoNode.ts", "ui/src/store/storeVideoNodeImpl.ts", "ui/src/lib/videoNodeEdit.ts"]) {
      assert.ok(readFileSync(file, "utf8").split("\n").length < 500, file);
    }
    const css = readFileSync("ui/src/styles/workflow-node.css", "utf8");
    const own = css.slice(css.indexOf("/* Grok Video node"));
    assert.equal(/border-radius/.test(own), false);
  });
});
