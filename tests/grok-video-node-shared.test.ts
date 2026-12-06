import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MAX_REF2V_DURATION_15, MAX_REF2V_REFERENCES, MAX_VIDEO_DURATION, MIN_VIDEO_DURATION, VALID_VIDEO_ASPECT_RATIOS, VALID_VIDEO_RESOLUTIONS,
  GROK_VIDEO_MODEL_15, validateVideoDurationForRequest, validateVideoResolutionForRequest,
} from "../lib/imageModels.ts";
import { canvasGraphToWorkflow, validateWorkflow, assignInputPorts, NODE_TYPE_REGISTRY } from "../shared/index.ts";
import { canConnectPortTypes } from "../shared/workflow/ports.ts";
import {
  VIDEO_ASPECT_RATIOS, VIDEO_DURATION_MAX, VIDEO_DURATION_MIN, VIDEO_MAX_REFERENCE_IMAGES, VIDEO_NODE_MODEL, VIDEO_RESOLUTIONS,
  parseVideoNodeOptions, videoModeOf, videoNodeCheck, videoNodeIssues,
} from "../shared/workflow/videoNode.ts";

/**
 * The Grok Video node judges its settings with shared/workflow/videoNode.ts, which may not import lib/. This pins every value
 * and every rule there to the ones the video route applies (lib/imageModels.ts), so the two cannot drift apart unseen.
 */

test("the node's model and option lists are the route's own", () => {
  assert.equal(VIDEO_NODE_MODEL, GROK_VIDEO_MODEL_15);
  assert.deepEqual([...VIDEO_RESOLUTIONS].sort(), [...VALID_VIDEO_RESOLUTIONS].sort());
  assert.deepEqual([...VIDEO_ASPECT_RATIOS].sort(), [...VALID_VIDEO_ASPECT_RATIOS].sort());
  assert.equal(VIDEO_DURATION_MIN, MIN_VIDEO_DURATION);
  assert.equal(VIDEO_DURATION_MAX, MAX_VIDEO_DURATION);
  assert.equal(VIDEO_MAX_REFERENCE_IMAGES, MAX_REF2V_REFERENCES);
  assert.equal(MAX_REF2V_DURATION_15, VIDEO_DURATION_MAX, "reference-to-video takes the full range on 1.5");
});

test("a resolution is refused by the node exactly when the route refuses it", () => {
  for (const resolution of VIDEO_RESOLUTIONS) {
    for (const images of [0, 1, 2, 14]) {
      for (const imageRole of ["start", "reference"] as const) {
        if (images > (imageRole === "start" ? 1 : 14)) continue;
        const mode = videoModeOf(imageRole, images);
        const route = validateVideoResolutionForRequest(VIDEO_NODE_MODEL, resolution, mode, { allowTextCanvasShim: true });
        const node = videoNodeIssues({ videoResolution: resolution, videoImageRole: imageRole }, images).some((issue) => issue.reason === "referenceResolution");
        assert.equal(node, "error" in route, `${resolution} ${mode} ${images} images`);
      }
    }
  }
});

test("every duration the node takes passes the route's duration rule, and the others fail", () => {
  for (let duration = 0; duration <= 16; duration += 1) {
    const inside = duration >= VIDEO_DURATION_MIN && duration <= VIDEO_DURATION_MAX;
    assert.equal(parseVideoNodeOptions({ videoDuration: duration }).ok, inside, String(duration));
    if (inside) assert.deepEqual(validateVideoDurationForRequest(VIDEO_NODE_MODEL, duration, "reference-to-video"), { ok: true });
  }
  assert.equal(parseVideoNodeOptions({ videoDuration: 5.5 }).ok, false);
  assert.equal(parseVideoNodeOptions({ videoDuration: "6" }).ok, false);
});

test("images: a first frame is one, references stop at 14, and a count past either is named", () => {
  assert.equal(videoModeOf("start", 0), "text-to-video");
  assert.equal(videoModeOf("start", 1), "image-to-video");
  assert.equal(videoModeOf("reference", 1), "reference-to-video");
  assert.equal(videoModeOf("start", 2), "reference-to-video");
  assert.deepEqual(videoNodeIssues({ videoResolution: "720p" }, 1), []);
  assert.deepEqual(videoNodeIssues({ videoResolution: "1080p" }, 1), [], "1080p is allowed with a single first frame");
  assert.deepEqual(videoNodeIssues({ videoResolution: "1080p" }, 0), [], "and with text only");
  assert.deepEqual(videoNodeIssues({ videoResolution: "720p", videoImageRole: "reference" }, 14), []);
  assert.deepEqual(videoNodeIssues({ videoResolution: "720p", videoImageRole: "reference" }, 15).map((issue) => issue.reason), ["referenceCount"]);
  assert.deepEqual(videoNodeIssues({ videoImageRole: "start" }, 2).map((issue) => issue.reason), ["startFrameCount"]);
  assert.deepEqual(videoNodeIssues({ videoResolution: "1080p", videoImageRole: "reference" }, 1).map((issue) => issue.reason), ["referenceResolution"]);
});

const node = (id: string, type: string, data: Record<string, unknown>) => ({ id, x: 0, y: 0, type, data });
const edge = (id: string, source: string, target: string, sourceHandle: string, targetHandle: string) => ({ id, source, target, data: { sourceHandle, targetHandle } });

test("a video node is a registry type whose images arrive as ordered refs and whose output is a video", () => {
  assert.deepEqual(NODE_TYPE_REGISTRY["video.generate"].inputs, { prompt: { type: "text", many: false }, refs: { type: "image[]", many: true } });
  assert.deepEqual(NODE_TYPE_REGISTRY["video.generate"].outputs, { video: { type: "video" } });
  assert.equal(canConnectPortTypes("video", "image"), false);
  assert.equal(canConnectPortTypes("video", "image[]"), false);
  assert.equal(canConnectPortTypes("image", "video"), false);

  const graph = {
    nodes: [node("t", "textNode", { nodeType: "text-input", prompt: "x" }), node("a", "imageNode", {}), node("b", "imageNode", {}),
      node("v", "videoNode", { nodeType: "video-generate", videoDuration: 6, video: { duration: 6 }, imageUrl: "/generated/x.mp4", serverNodeId: "x" })],
    edges: [edge("e0", "t", "v", "prompt-out", "prompt-in"), edge("e1", "a", "v", "image-out", "img1"), edge("e2", "b", "v", "image-out", "img2")],
  };
  const ports = assignInputPorts(graph.nodes.map((n) => ({ id: n.id, type: n.type, data: n.data })), graph.edges.map((e) => ({ id: e.id, source: e.source, target: e.target, ...e.data })));
  assert.deepEqual([...ports.entries()].filter(([id]) => id !== "e0"), [["e1", { port: "refs", index: 0 }], ["e2", { port: "refs", index: 1 }]]);
  const workflow = canvasGraphToWorkflow(graph);
  assert.deepEqual(validateWorkflow(workflow), { ok: true, issues: [] });
  const video = workflow.nodes.find((n) => n.id === "v")!;
  assert.equal(video.type, "video.generate");
  assert.deepEqual(video.params, { videoDuration: 6 }, "the clip, its facts and the node kind are results or identity, not parameters");
});

test("a video wired into an image input or the save node is a type clash, and the node's own limits come through the capability hook", () => {
  const bad = canvasGraphToWorkflow({
    nodes: [node("v", "videoNode", { nodeType: "video-generate" }), node("i", "imageNode", {}), node("s", "imageSaveNode", { nodeType: "image-save" })],
    edges: [edge("e1", "v", "i", "video-out", "img1"), edge("e2", "v", "s", "video-out", "images-in")],
  });
  const result = validateWorkflow(bad);
  assert.equal(result.ok, false);
  assert.deepEqual(result.issues.map((issue) => issue.code), ["EDGE_TYPE_MISMATCH", "EDGE_TYPE_MISMATCH"]);

  const many = Array.from({ length: 3 }, (_, i) => node(`a${i}`, "imageNode", {}));
  const over = canvasGraphToWorkflow({
    nodes: [...many, node("v", "videoNode", { nodeType: "video-generate", videoResolution: "1080p", videoImageRole: "reference" })],
    edges: many.map((n, i) => edge(`e${i}`, n.id, "v", "image-out", `img${i + 1}`)),
  });
  assert.equal(validateWorkflow(over).ok, true, "the structure is fine");
  const checked = validateWorkflow(over, { capabilityCheck: videoNodeCheck });
  assert.deepEqual(checked.issues.map((issue) => issue.code), ["CAPABILITY_LIMIT_EXCEEDED"]);
});
