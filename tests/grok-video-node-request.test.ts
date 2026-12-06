import assert from "node:assert/strict";
import { test } from "node:test";
import {
  GROK_VIDEO_MODEL_15, MAX_REF2V_REFERENCES, normalizeVideoDuration, normalizeVideoAspectRatio, normalizeVideoResolution,
  validateVideoDurationForRequest, validateVideoResolutionForRequest,
} from "../lib/imageModels.ts";
import { isVideoGenerationError, normalizeVideoGenerationRequest } from "../lib/videoGenerationRequest.ts";
import { buildVideoNodeRequest, planVideoNode, videoPromptOf, videoSlotCount } from "../ui/src/lib/grokVideoNode.ts";
import type { GraphEdge, GraphNode } from "../ui/src/store/storeTypes.ts";

/**
 * What the Grok Video node sends and what keeps it from sending. The request is built from the canvas, then judged by the very
 * helpers the video route calls before it admits a job (lib/imageModels.ts, lib/videoGenerationRequest.ts); no request is made.
 */

const IDS = { requestId: "vid_test", sessionId: "s1" } as const;
const mk = (id: string, type: string, data: Record<string, unknown>): GraphNode =>
  ({ id, type, position: { x: 0, y: 0 }, data: { clientId: id, prompt: "", imageUrl: null, status: "empty", ...data } }) as unknown as GraphNode;
const edge = (id: string, source: string, target: string, sourceHandle: string, targetHandle: string): GraphEdge =>
  ({ id, source, target, sourceHandle, targetHandle }) as GraphEdge;
const image = (id: string, file = `${id}.png`) => mk(id, "imageNode", { imageUrl: `/generated/${file}`, serverNodeId: id });
const video = (data: Record<string, unknown> = {}) => mk("v", "videoNode", { nodeType: "video-generate", prompt: "a dog runs", ...data });
const slot = (n: number, source: string) => edge(`e${n}`, source, "v", "image-out", `img${n}`);

/** The checks routes/video.ts runs on a body before startJob. */
function routeAccepts(request: NonNullable<ReturnType<typeof ok>>): boolean {
  const body = request as unknown as Record<string, unknown>;
  const normalized = normalizeVideoGenerationRequest(body as Parameters<typeof normalizeVideoGenerationRequest>[0]);
  if (isVideoGenerationError(normalized)) return false;
  for (const check of [normalizeVideoDuration(body.duration), normalizeVideoResolution(body.resolution), normalizeVideoAspectRatio(body.aspectRatio)]) {
    if ("error" in check) return false;
  }
  const mode = request.mode!;
  const refs = (request.referenceFilenames ?? []).length + (request.referenceImages ?? []).length;
  if (refs > MAX_REF2V_REFERENCES) return false;
  if ("error" in validateVideoResolutionForRequest(GROK_VIDEO_MODEL_15, request.resolution as "720p", mode, { allowTextCanvasShim: true })) return false;
  return !("error" in validateVideoDurationForRequest(GROK_VIDEO_MODEL_15, request.duration!, mode));
}
function ok(result: ReturnType<typeof buildVideoNodeRequest>) {
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.ok ? result.request : undefined!;
}
const reason = (result: ReturnType<typeof buildVideoNodeRequest>) => (result.ok === false ? result.reason : "ok");

test("text only: a text-to-video request on the subscription lane with the node's fixed model", () => {
  const request = ok(buildVideoNodeRequest([video({ videoDuration: 8, videoResolution: "1080p", videoAspectRatio: "16:9" })], [], "v", IDS));
  assert.deepEqual(request, { prompt: "a dog runs", provider: "grok", model: "grok-imagine-video-1.5", mode: "text-to-video", duration: 8, resolution: "1080p",
    aspectRatio: "16:9", sessionId: "s1", clientNodeId: "v", requestId: "vid_test" });
  assert.equal(routeAccepts(request), true);
});

test("defaults come from the shared helper, and the first frame goes by generated filename", () => {
  const request = ok(buildVideoNodeRequest([video(), image("a")], [slot(1, "a")], "v", IDS));
  assert.equal(request.mode, "image-to-video");
  assert.equal(request.sourceFilename, "a.png");
  assert.equal(request.referenceFilenames, undefined);
  assert.deepEqual([request.duration, request.resolution, request.aspectRatio], [6, "720p", "auto"]);
  assert.equal(routeAccepts(request), true);
  assert.equal(ok(buildVideoNodeRequest([video({ videoResolution: "1080p" }), image("a")], [slot(1, "a")], "v", IDS)).resolution, "1080p", "1080p is allowed with one first frame");
});

test("references go in slot order, up to the model's 14", () => {
  const nodes = [video({ videoImageRole: "reference" }), ...["c", "a", "b"].map((id) => image(id))];
  const request = ok(buildVideoNodeRequest(nodes, [slot(3, "b"), slot(1, "c"), slot(2, "a")], "v", IDS));
  assert.equal(request.mode, "reference-to-video");
  assert.deepEqual(request.referenceFilenames, ["c.png", "a.png", "b.png"]);
  assert.equal(request.sourceFilename, undefined);
  assert.equal(routeAccepts(request), true);
  const single = ok(buildVideoNodeRequest([video({ videoImageRole: "reference" }), image("a")], [slot(1, "a")], "v", IDS));
  assert.equal(single.mode, "reference-to-video", "one image can be a reference too");

  const many = Array.from({ length: 14 }, (_, i) => image(`r${i}`));
  const full = buildVideoNodeRequest([video({ videoImageRole: "reference" }), ...many], many.map((n, i) => slot(i + 1, n.id)), "v", IDS);
  assert.equal(routeAccepts(ok(full)), true);
  const over = [...many, image("r14")];
  assert.equal(reason(buildVideoNodeRequest([video({ videoImageRole: "reference" }), ...over], over.map((n, i) => slot(i + 1, n.id)), "v", IDS)), "referenceCount");
});

test("a limit the route would refuse is refused before any request exists", () => {
  const two = [image("a"), image("b")];
  const edges = [slot(1, "a"), slot(2, "b")];
  assert.equal(reason(buildVideoNodeRequest([video(), ...two], edges, "v", IDS)), "startFrameCount");
  assert.equal(reason(buildVideoNodeRequest([video({ videoImageRole: "reference", videoResolution: "1080p" }), ...two], edges, "v", IDS)), "referenceResolution");
  assert.equal(reason(buildVideoNodeRequest([video({ videoImageRole: "reference", videoResolution: "1080p" }), image("a")], [slot(1, "a")], "v", IDS)), "referenceResolution");
  assert.equal(reason(buildVideoNodeRequest([video({ videoDuration: 16 })], [], "v", IDS)), "duration");
  assert.equal(reason(buildVideoNodeRequest([video({ videoResolution: "4k" })], [], "v", IDS)), "resolution");
  assert.equal(reason(buildVideoNodeRequest([video({ videoAspectRatio: "7:5" })], [], "v", IDS)), "aspectRatio");
});

test("wiring that cannot carry an image is named with its socket", () => {
  const batch = edge("e1", "a", "v", "images-out", "img1");
  assert.deepEqual(buildVideoNodeRequest([video(), image("a")], [batch], "v", IDS), { ok: false, reason: "batchOutput", slot: 1 });
  assert.deepEqual(buildVideoNodeRequest([video(), mk("el", "elementReferenceNode", { nodeType: "element-reference", elementId: null, missing: true })], [edge("e1", "el", "v", "refs", "img2")], "v", IDS), { ok: false, reason: "elementMissing", slot: 2 });
  assert.deepEqual(buildVideoNodeRequest([video(), mk("a", "imageNode", {})], [slot(1, "a")], "v", IDS), { ok: false, reason: "imageMissing", slot: 1 });
  assert.deepEqual(buildVideoNodeRequest([video(), mk("a", "imageNode", { imageUrl: "/generated/clip.mp4", video: { duration: 5 } })], [slot(1, "a")], "v", IDS), { ok: false, reason: "notImage", slot: 1 });
  assert.deepEqual(buildVideoNodeRequest([video(), mk("t", "textNode", { nodeType: "text-input" })], [edge("e1", "t", "v", "prompt-out", "img1")], "v", IDS), { ok: false, reason: "notImage", slot: 1 });
  assert.equal(reason(buildVideoNodeRequest([video(), mk("s", "imageSaveNode", { nodeType: "image-save" })], [edge("e1", "v", "s", "video-out", "images-in")], "v", IDS)), "videoOutput");
});

test("a split node (layers or segment) hands its picked file to the video as a first frame, as the CLI does; one that shows nothing is refused by name", () => {
  const split = (id: string, type: string, data: Record<string, unknown> = {}) => mk(id, type, { nodeType: type === "layersNode" ? "image-layers" : "image-segment", ...data });
  for (const type of ["layersNode", "segmentNode"]) {
    const shown = split("s", type, { serverNodeId: "a-l1", imageUrl: "/generated/a-l1.png", status: "ready" });
    const request = ok(buildVideoNodeRequest([video(), shown], [slot(1, "s")], "v", IDS));
    assert.deepEqual([request.mode, request.sourceFilename], ["image-to-video", "a-l1.png"], type);
    assert.equal(routeAccepts(request), true);
    const plan = planVideoNode([video(), shown], [slot(1, "s")], "v");
    assert.deepEqual(plan.ok && plan.inputs, [{ kind: "file", slot: 1, filename: "a-l1.png" }], type);
    // Nothing picked (a segment result before a pick, a layers node never run, or a stale pair of fields) is a named refusal, never a run of the split node.
    assert.deepEqual(buildVideoNodeRequest([video(), split("s", type)], [slot(1, "s")], "v", IDS), { ok: false, reason: "splitNotRun", slot: 1 }, type);
    assert.deepEqual(buildVideoNodeRequest([video(), split("s", type, { serverNodeId: null, imageUrl: "/generated/a.png" })], [slot(1, "s")], "v", IDS), { ok: false, reason: "splitNotRun", slot: 1 }, type);
    assert.deepEqual(buildVideoNodeRequest([video(), split("s", type, { serverNodeId: "x", imageUrl: "/generated/segments/h/1.png" })], [slot(1, "s")], "v", IDS), { ok: false, reason: "splitNotRun", slot: 1 }, "a file in a folder is no node output");
  }
  const two = ok(buildVideoNodeRequest([video({ videoImageRole: "reference" }), image("a"), split("s", "layersNode", { serverNodeId: "b", imageUrl: "/generated/b.png" })], [slot(1, "a"), slot(2, "s")], "v", IDS));
  assert.deepEqual(two.referenceFilenames, ["a.png", "b.png"], "a split node and an image node mix as references");
});

test("the prompt: the node's own text, a wired text node, or a finished MPW result; an unrun MPW is a stated precondition", () => {
  assert.equal(reason(buildVideoNodeRequest([video({ prompt: "  " })], [], "v", IDS)), "prompt");
  const text = mk("t", "textNode", { nodeType: "text-input", prompt: "from text" });
  const link = (source: string) => edge("p", source, "v", "prompt-out", "prompt-in");
  assert.equal(ok(buildVideoNodeRequest([video(), text], [link("t")], "v", IDS)).prompt, "from text");
  const mpw = (data: Record<string, unknown>) => mk("m", "mpwNode", { nodeType: "mpw", prompt: "raw", ...data });
  assert.equal(reason(buildVideoNodeRequest([video(), mpw({})], [link("m")], "v", IDS)), "mpwNotRun");
  assert.equal(reason(buildVideoNodeRequest([video(), mpw({ workflowPhase: "preparing", workflowOutput: "partial" })], [link("m")], "v", IDS)), "mpwNotRun");
  assert.equal(reason(buildVideoNodeRequest([video(), mpw({ workflowPhase: "error", workflowOutput: "" })], [link("m")], "v", IDS)), "mpwNotRun");
  assert.equal(ok(buildVideoNodeRequest([video(), mpw({ workflowPhase: "ready", workflowOutput: "polished" })], [link("m")], "v", IDS)).prompt, "polished");
  assert.equal(reason(buildVideoNodeRequest([video(), image("a")], [edge("p", "a", "v", "image-out", "prompt-in")], "v", IDS)), "promptSource");
  const nodes = [video(), mpw({})];
  assert.deepEqual(videoPromptOf(nodes, [link("m")], nodes[0]!), { reason: "mpwNotRun" });
});

test("sockets: one for a first frame; references grow to the connected slot and stop at 14", () => {
  assert.equal(videoSlotCount(video(), []), 1);
  assert.equal(videoSlotCount(video({ videoImageRole: "reference", inputCount: 4 }), []), 4);
  assert.equal(videoSlotCount(video({ videoImageRole: "reference", inputCount: 40 }), []), 14);
  assert.equal(videoSlotCount(video({ videoImageRole: "reference", inputCount: 2 }), [slot(6, "a")]), 6, "a connected socket is always drawn");
  assert.equal(videoSlotCount(video({ inputCount: 9 }), []), 1, "a first-frame node draws one");
});

const element = (id: string, refCount = 1) => mk(id, "elementReferenceNode", { nodeType: "element-reference", elementId: `asset_${id}`, elementName: id, refCount, missing: false });
const elementEdge = (n: number, source: string) => edge(`el${n}`, source, "v", "refs", `img${n}`);
const PNG = (name: string) => `data:image/png;base64,${name}`;

test("an image-load (element) node is a first frame by its first photo, sent as a lone data URL", () => {
  const nodes = [video({ videoResolution: "1080p" }), element("el")];
  const plan = planVideoNode(nodes, [elementEdge(1, "el")], "v");
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.ok ? plan.inputs.map((input) => input.kind) : [], ["element"]);
  assert.equal(plan.ok ? plan.imageCount : 0, 1, "a first frame is one picture whatever the element holds");
  const request = ok(buildVideoNodeRequest(nodes, [elementEdge(1, "el")], "v", IDS, { elements: new Map([["el", [PNG("one"), PNG("two")]]]) }));
  assert.equal(request.mode, "image-to-video");
  assert.equal(request.sourceImage, PNG("one"));
  assert.equal(request.sourceFilename, undefined);
  assert.equal(request.resolution, "1080p");
  assert.equal(routeAccepts(request), true);
  assert.deepEqual(buildVideoNodeRequest(nodes, [elementEdge(1, "el")], "v", IDS), { ok: false, reason: "elementUnresolved", slot: 1 }, "an element that was not read is not sent empty");
  assert.deepEqual(buildVideoNodeRequest(nodes, [elementEdge(1, "el")], "v", IDS, { elements: new Map([["el", []]]) }), { ok: false, reason: "elementUnresolved", slot: 1 });
});

test("a finished image node that holds its picture as data is a first frame the same way", () => {
  const holder = mk("d", "imageNode", { imageUrl: PNG("pic"), status: "ready" });
  const request = ok(buildVideoNodeRequest([video(), holder], [slot(1, "d")], "v", IDS));
  assert.deepEqual([request.mode, request.sourceImage, request.sourceFilename], ["image-to-video", PNG("pic"), undefined]);
  assert.equal(routeAccepts(request), true);
});

test("references from elements and files keep their socket order: a mix is read as data first", () => {
  const nodes = [video({ videoImageRole: "reference", inputCount: 3 }), element("el", 2), image("a"), image("b")];
  const edges = [elementEdge(1, "el"), slot(2, "a"), slot(3, "b")];
  const elements = new Map([["el", [PNG("e1"), PNG("e2")]]]);
  assert.deepEqual(buildVideoNodeRequest(nodes, edges, "v", IDS, { elements }), { ok: false, reason: "mixedInputs" }, "files and data cannot keep their order together");
  const files = new Map([["a.png", PNG("A")], ["b.png", PNG("B")]]);
  const request = ok(buildVideoNodeRequest(nodes, edges, "v", IDS, { elements, files }));
  assert.equal(request.mode, "reference-to-video");
  assert.deepEqual(request.referenceImages, [PNG("e1"), PNG("e2"), PNG("A"), PNG("B")]);
  assert.equal(request.referenceFilenames, undefined);
  assert.equal(routeAccepts(request), true);
  const onlyElements = ok(buildVideoNodeRequest([video({ videoImageRole: "reference" }), element("el", 2)], [elementEdge(1, "el")], "v", IDS, { elements }));
  assert.deepEqual(onlyElements.referenceImages, [PNG("e1"), PNG("e2")]);
});

test("the limits count the photos an element really holds, before and after it is read", () => {
  const many = Array.from({ length: 14 }, (_, i) => image(`r${i}`));
  const edges = [...many.map((n, i) => slot(i + 1, n.id)), elementEdge(15, "el")];
  const role = { videoImageRole: "reference" };
  assert.equal(reason(buildVideoNodeRequest([video(role), ...many, element("el")], edges, "v", IDS)), "referenceCount", "14 files and one more photo");
  const two = [element("e1", 1)];
  const read = new Map([["e1", Array.from({ length: 15 }, (_, i) => PNG(`p${i}`))]]);
  assert.equal(reason(buildVideoNodeRequest([video(role), ...two], [elementEdge(1, "e1")], "v", IDS, { elements: read })), "referenceCount", "the element held more than it said");
  assert.equal(reason(buildVideoNodeRequest([video({ ...role, videoResolution: "1080p" }), element("e1", 1)], [elementEdge(1, "e1")], "v", IDS, { elements: new Map([["e1", [PNG("x")]]]) })), "referenceResolution");
});
