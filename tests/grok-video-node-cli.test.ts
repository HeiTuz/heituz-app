import assert from "node:assert/strict";
import { test } from "node:test";
import { portableTemplateGraph } from "../lib/nodeTemplateFile.ts";
import {
  EDITABLE_FIELDS, PUBLIC_NODE_KINDS, applyNodeEdits, describeTemplateGraph, editableNodes, parseNodeEdits, resolveNodeEdits,
  sessionGraphOfTemplate, workflowNodeKind, workflowTargets,
  type EditableNode, type SessionGraph, type TemplateGraph,
} from "../bin/lib/workflowGraph.ts";

/**
 * A Grok Video node as `heituz workflow` reads it from a saved template: the node the studio draws, its sockets, its settings and
 * the node edits that change them. The template file the app writes is the input, so a template written with the node opens the same way.
 */

/** The canvas the studio saves: a prompt node, a finished image, an image-load node, a Grok Video node and the save node. */
const CANVAS = {
  nodes: [
    { id: "t1", type: "textNode", position: { x: 0, y: 0 }, data: { nodeType: "text-input", prompt: "a heron over water", status: "idle" } },
    { id: "i1", type: "imageNode", position: { x: 240, y: 0 }, data: { provider: "grok", model: "grok-imagine-image", size: "grok:3:4:1k", n: 4, imageUrl: "/generated/i1.png", serverNodeId: "i1", status: "ready" } },
    { id: "el1", type: "elementReferenceNode", position: { x: 240, y: 200 }, data: { nodeType: "element-reference", elementId: "asset_1", elementName: "harbour.png", refCount: 2, missing: false } },
    { id: "v1", type: "videoNode", position: { x: 480, y: 0 }, data: { nodeType: "video-generate", videoDuration: 9, videoResolution: "720p", videoAspectRatio: "16:9", videoImageRole: "reference", inputCount: 3, imageUrl: "/generated/clip.mp4", serverNodeId: "clip", status: "ready", video: { duration: 9, resolution: "720p", aspectRatio: "16:9" } } },
    { id: "s1", type: "imageSaveNode", position: { x: 720, y: 0 }, data: { nodeType: "image-save" } },
  ],
  edges: [
    { id: "e_prompt", source: "t1", target: "v1", sourceHandle: "prompt-out", targetHandle: "prompt-in" },
    { id: "e_img1", source: "i1", target: "v1", sourceHandle: "image-out", targetHandle: "img1" },
    { id: "e_img2", source: "el1", target: "v1", sourceHandle: "image-out", targetHandle: "img2" },
    { id: "e_save", source: "i1", target: "s1", sourceHandle: "image-out", targetHandle: "images-in" },
  ],
};

/** The template file the app writes for that canvas, and the instantiated graph the CLI is handed. */
const FILE = portableTemplateGraph(CANVAS, "strict");
const OPENED: SessionGraph = sessionGraphOfTemplate(FILE as unknown as TemplateGraph);
const nodeData = (id: string): Record<string, unknown> => OPENED.nodes.find((node) => node.id === id)!.data;
const handlessOf = (graph: SessionGraph) => graph.edges.map((edge) => [edge.id, edge.data.sourceHandle, edge.data.targetHandle]);

test("a Grok Video node is a kind of its own: the contract table and the run target leave it out", () => {
  assert.equal(workflowNodeKind({ type: "videoNode" }), "video");
  assert.equal(workflowNodeKind({ data: { nodeType: "video-generate" } }), "video");
  assert.equal(workflowNodeKind({ type: "imageNode", data: { provider: "grok" } }), "image");
  assert.equal(workflowNodeKind({ type: "imageNode", data: { kind: "video" } }), "image", "the older seed's video mode is still an image node");
  assert.deepEqual(PUBLIC_NODE_KINDS, ["reference", "generator", "text", "mpw", "save", "textSave", "video", "falVideo", "layers", "segment", "pick", "styling"]);
  assert.deepEqual(EDITABLE_FIELDS.video, ["prompt", "duration", "resolution", "aspectRatio", "imageRole"]);
  assert.deepEqual(workflowTargets(OPENED), ["i1"], "the one image node the other image nodes do not take from");
});

test("the template file drops the clip and opens as the node the canvas draws, with its sockets as the studio names them", () => {
  assert.equal(JSON.stringify(FILE).includes("clip.mp4"), false);
  const saved = FILE.nodes.find((node) => node.id === "v1")!;
  assert.equal(saved.type, "videoNode");
  assert.deepEqual({ ...saved.data }, { nodeType: "video-generate", videoDuration: 9, videoResolution: "720p", videoAspectRatio: "16:9", videoImageRole: "reference", inputCount: 3, status: "idle" });
  assert.deepEqual(nodeData("v1"), { serverNodeId: null, parentServerNodeId: null, prompt: "", imageUrl: null,
    nodeType: "video-generate", videoDuration: 9, videoResolution: "720p", videoAspectRatio: "16:9", videoImageRole: "reference", inputCount: 3,
    status: "empty", pendingRequestId: null, pendingPhase: null, clientId: "v1" });
  assert.deepEqual(handlessOf(OPENED), [["e_prompt", "prompt-out", "prompt-in"], ["e_img1", "image-out", "img1"], ["e_img2", "image-out", "img2"], ["e_save", "image-out", "images-in"]]);
});

test("a setting outside the shared limits never reaches the file, and an unnamed socket takes the lowest free one", () => {
  const bad = portableTemplateGraph({ nodes: [{ id: "v", type: "videoNode", position: { x: 0, y: 0 }, data: { nodeType: "video-generate", videoDuration: 99, videoResolution: "4k" } }], edges: [] }, "lenient");
  assert.deepEqual({ ...bad.nodes[0]!.data }, { nodeType: "video-generate", status: "idle" });
  const loose = sessionGraphOfTemplate({ nodes: [
    { id: "a", type: "imageNode", position: { x: 0, y: 0 }, data: { provider: "grok" } },
    { id: "b", type: "imageNode", position: { x: 0, y: 80 }, data: { provider: "grok" } },
    { id: "v", type: "videoNode", position: { x: 240, y: 0 }, data: { nodeType: "video-generate", videoImageRole: "reference" } },
  ], edges: [
    { id: "e1", source: "a", target: "v", sourceHandle: "output", targetHandle: "img2" },
    { id: "e2", source: "b", target: "v", sourceHandle: "output", targetHandle: "input" },
  ] } as unknown as TemplateGraph);
  assert.deepEqual(handlessOf(loose), [["e1", "source-right", "img2"], ["e2", "source-right", "img1"]]);
  assert.equal(loose.nodes.find((node) => node.id === "v")!.data.inputCount, 2, "the node draws the sockets its edges reach");
});

test("a listing names the video node and its settings, and a template without one keeps the shape it always had", () => {
  assert.deepEqual(describeTemplateGraph(FILE as unknown as TemplateGraph), {
    nodes: 5, promptNodes: 1, saveNodes: 1, targets: ["i1"],
    images: [{ nodeId: "i1", provider: "grok", model: "grok-imagine-image", count: 4 }], mpw: [],
    videoNodes: 1, videos: [{ nodeId: "v1", duration: 9, resolution: "720p", aspectRatio: "16:9", imageRole: "reference" }],
  });
  const plain = describeTemplateGraph({ nodes: [{ id: "g", type: "imageNode", data: { provider: "grok" } }], edges: [] });
  assert.equal("videoNodes" in plain, false);
  assert.equal("videos" in plain, false);
});

test("editNodes lists the video node with the fields it takes, its own prompt and the sockets that feed it", () => {
  const listed = editableNodes(FILE as unknown as TemplateGraph, new Map());
  const video = listed.find((entry) => entry.node === "v1")!;
  assert.deepEqual({ kind: video.kind, editable: video.editable, current: video.current }, {
    kind: "video",
    editable: ["duration", "resolution", "aspectRatio", "imageRole"],
    current: { prompt: "", promptFromNode: true, duration: 9, resolution: "720p", aspectRatio: "16:9", imageRole: "reference", inputCount: 3,
      inputs: [{ handle: "img1", from: "i1", fromKind: "generator" }, { handle: "img2", from: "el1", fromKind: "reference" }], runsInApp: true },
  });
  const noPrompt: TemplateGraph = { nodes: [{ id: "v", type: "videoNode", data: { nodeType: "video-generate", prompt: "a slow pan" } }], edges: [] };
  const alone = editableNodes(noPrompt, new Map())[0]!;
  assert.deepEqual([alone.kind, alone.editable], ["video", ["prompt", "duration", "resolution", "aspectRatio", "imageRole"]]);
  assert.equal(alone.current.prompt, "a slow pan");
  assert.deepEqual([alone.current.duration, alone.current.resolution, alone.current.aspectRatio, alone.current.imageRole], [6, "720p", "auto", "start"]);
});

test("the video settings are edited by the shared rules, and refused with their message when they are out of range", () => {
  const parsed = parseNodeEdits([{ node: "v1", set: { duration: 12, resolution: "480p", aspectRatio: "9:16", imageRole: "reference" } }]);
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.ok ? parsed.edits[0]!.set : {}, { duration: 12, resolution: "480p", aspectRatio: "9:16", imageRole: "reference" });
  const refused: Array<[Record<string, unknown>, RegExp]> = [
    [{ duration: 0 }, /duration must be an integer between 1 and 15/],
    [{ duration: 1.5 }, /duration must be an integer/],
    [{ resolution: "4k" }, /resolution must be one of: 480p, 720p, 1080p/],
    [{ aspectRatio: "7:5" }, /aspectRatio must be one of: auto, 16:9/],
    [{ imageRole: "end" }, /imageRole must be one of: start, reference/],
  ];
  for (const [set, message] of refused) {
    const bad = parseNodeEdits([{ node: "v1", set }]);
    assert.equal(bad.ok, false, JSON.stringify(set));
    assert.equal(bad.ok === false ? bad.code : "", "WORKFLOW_EDIT_INVALID");
    assert.match(bad.ok === false ? bad.message : "", message);
  }
  const unknown = parseNodeEdits([{ node: "v1", set: { model: "grok-imagine-video-1.5" } }]);
  assert.equal(unknown.ok === false ? unknown.code : "", "WORKFLOW_EDIT_FIELD_NOT_ALLOWED");
  assert.match(unknown.ok === false ? unknown.message : "", /images, size, n, prompt, duration, resolution, aspectRatio, imageRole/);
});

test("an applied edit writes the settings onto the node's data and leaves the rest of the graph alone", () => {
  const listed: EditableNode[] = editableNodes(FILE as unknown as TemplateGraph, new Map());
  const resolved = resolveNodeEdits(listed, [{ node: "v1", set: { duration: 3, resolution: "1080p", imageRole: "start" } }]);
  assert.equal(resolved.ok, true);
  const graph = applyNodeEdits(OPENED, resolved.ok ? resolved.resolved : []);
  assert.deepEqual(graph.nodes.find((node) => node.id === "v1")!.data, { serverNodeId: null, parentServerNodeId: null, prompt: "", imageUrl: null,
    nodeType: "video-generate", videoDuration: 3, videoResolution: "1080p", videoAspectRatio: "16:9", videoImageRole: "start", inputCount: 3,
    status: "empty", pendingRequestId: null, pendingPhase: null, clientId: "v1" });
  assert.deepEqual(nodeData("v1"), OPENED.nodes.find((node) => node.id === "v1")!.data, "the graph it was given is not changed");
  assert.deepEqual(graph.nodes.find((node) => node.id === "i1")!.data, OPENED.nodes.find((node) => node.id === "i1")!.data);
});

