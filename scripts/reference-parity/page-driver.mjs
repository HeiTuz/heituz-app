// Page-side driver of the reference parity scripts. harness.mjs bundles it with esbuild (iife, global `PAR`) and runs it
// in headless Chromium next to the detect worker and the RetouchRenderer from ui/src. Browser globals go through
// globalThis so the file passes the Node-only lint environment. Nothing here changes the retouch engine.
import { RetouchRenderer, STAGE_RAW } from "../../ui/src/lib/retouch/renderer";
import { DEFAULT_RECIPE, normalizeBody } from "../../ui/src/lib/retouch/recipe";
import { DEFAULT_BODY, bodyBoundaries } from "../../ui/src/lib/retouch/bodyWarp";
import { DEFAULT_FACE, FACE_KEYS, UNIPOLAR_FACE_KEYS, withFaceValue } from "../../ui/src/lib/retouch/faceKeys";
import { buildSkinBase, composeSkinPack } from "../../ui/src/lib/retouch/skinPack";
import { normalizeSkin } from "../../ui/src/lib/retouch/skinRecipe";
import { buildSkinTexturePack } from "../../ui/src/lib/retouch/skinTexturePack";
import { waistContourAvailable } from "../../ui/src/lib/retouch/waistContour";
import { composeWarp } from "../../ui/src/lib/retouch/warpMap";

const g = globalThis;
const DETECT_TIMEOUT_MS = 120000;
const state = { worker: null, requestId: 0, renderer: null, detection: null, boundaries: null, raw: null };

// A request is answered by exactly one worker message with the same id; the timer only fails a hung detector.
function send(request) {
  return new Promise((resolveReply, reject) => {
    const mine = ++state.requestId;
    const timer = setTimeout(() => reject(new Error("detection timeout")), DETECT_TIMEOUT_MS);
    state.worker.addEventListener("message", function receive(event) {
      if (event.data.id !== mine) return;
      clearTimeout(timer);
      state.worker.removeEventListener("message", receive);
      if (event.data.type === "error") reject(new Error(JSON.stringify(event.data.error))); else resolveReply(event.data);
    });
    state.worker.postMessage({ ...request, id: mine });
  });
}

function toBase64(bytes) {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

/** Plain data for node: first face (478 x/y), first pose (33 x/y/visibility) and the person probability (1 - background) as float32. */
function summarize(result) {
  const face = result.faces?.[0] ?? null;
  const pose = result.poses?.[0] ?? null;
  const seg = result.segmentation;
  let person = null;
  if (seg) {
    const probability = new Float32Array(seg.width * seg.height);
    const background = seg.classes[0];
    for (let i = 0; i < probability.length; i += 1) probability[i] = Math.max(0, Math.min(1, 1 - background[i]));
    person = { width: seg.width, height: seg.height, data: toBase64(new Uint8Array(probability.buffer)) };
  }
  return {
    original: result.original,
    kinds: result.kinds,
    faceCount: result.faces ? result.faces.length : null,
    poseCount: result.poses ? result.poses.length : null,
    face: face ? face.map((point) => [point.x, point.y]) : null,
    pose: pose ? pose.map((point) => [point.x, point.y, point.visibility ?? 1]) : null,
    person,
  };
}

/** Starts the detect worker, detects the source image with every kind, and builds the renderer on it. */
export async function boot({ workerFile, sourceUrl, kinds }) {
  state.worker = new g.Worker(`/assets/${workerFile}`, { type: "module" });
  await send({ type: "init", assetBase: "/retouch/", maxEdge: 2048, maxSourceBytes: 67108864 });
  const reply = await send({ type: "detect", imageId: "src", source: sourceUrl, kinds });
  state.detection = reply.result;
  const pose = reply.result.poses?.[0] ?? null;
  state.boundaries = pose ? bodyBoundaries(pose) : null;
  const img = new g.Image();
  img.src = sourceUrl;
  await img.decode();
  const canvas = g.document.createElement("canvas");
  canvas.width = 640;
  canvas.height = 640;
  g.document.body.append(canvas);
  state.renderer = RetouchRenderer.create(canvas);
  if (!state.renderer) throw new Error("WebGL2 renderer unavailable");
  state.renderer.setSource(img, img.naturalWidth, img.naturalHeight);
  state.raw = state.renderer.renderSmall(STAGE_RAW);
  return {
    faces: reply.result.faces ? reply.result.faces.length : 0,
    poses: reply.result.poses ? reply.result.poses.length : 0,
    keys: FACE_KEYS,
    unipolar: [...UNIPOLAR_FACE_KEYS],
    boundaries: state.boundaries,
    waistContourAvailable: waistContourAvailable(reply.result),
    source: summarize(reply.result),
  };
}

/** Detects an image by URL (same origin) or Blob with the already running worker. */
export async function detect({ imageId, source, kinds }) {
  const reply = await send({ type: "detect", imageId, source, kinds });
  return summarize(reply.result);
}

/**
 * The whole detection result as plain data for scripts/retouch-golden/packDetect.mjs: landmark x/y as numbers (exact doubles),
 * pose visibility as null when the detector gave none, and every mask plane as base64 float32.
 */
export async function detectRaw({ imageId, source, kinds }) {
  const { result } = await send({ type: "detect", imageId, source, kinds });
  const planes = (masks) => ({ width: masks.width, height: masks.height, classes: masks.classes.map((plane) => toBase64(new Uint8Array(plane.buffer, plane.byteOffset, plane.byteLength))) });
  return {
    original: result.original,
    input: result.input,
    kinds: result.kinds,
    faces: result.faces ? result.faces.map((face) => face.map((point) => [point.x, point.y])) : null,
    poses: result.poses ? result.poses.map((pose) => pose.map((point) => [point.x, point.y, point.visibility ?? null])) : null,
    segmentation: result.segmentation ? planes(result.segmentation) : null,
    faceSegmentations: (result.faceSegmentations ?? []).map((item) => ({ faceIndex: item.faceIndex, crop: item.crop, masks: planes(item.masks) })),
  };
}

/**
 * Renders the source with a recipe built the way the app builds it: face values set on DEFAULT_FACE with withFaceValue
 * (so faceSize, faceWidth and eyeSize use the current geometry versions, as a new edit in the app does), body fields over
 * DEFAULT_BODY plus the pose boundaries the app derives (useCanvasRetouch), and skin values with the skin pack the app
 * builds from the small raw render (useSkinPack). Face-only specs keep the default body and skin.
 */
export function renderPng(spec) {
  const renderer = state.renderer;
  const recipe = structuredClone(DEFAULT_RECIPE);
  recipe.face = spec.faceRecipe ?? appFace(spec.faceValues);
  if (spec.contourVersion) recipe.face.contourVersion = spec.contourVersion;
  if (spec.body) recipe.body = normalizeBody({ ...DEFAULT_BODY, ...state.boundaries, ...spec.body });
  if (spec.skin) recipe.skin = normalizeSkin(spec.skin);
  renderer.setRecipe(recipe);
  renderer.setWarp(recipe, state.detection);
  renderer.setSkin(recipe.skin, spec.skin ? skinPack(recipe.skin) : null);
  // A leg stretch grows the canvas (outputHeight); the reference keeps the size and crops the bottom. Reading the full output
  // and keeping the top rows compares the same pixels without squeezing the grown canvas back to the source height.
  const w = renderer.sourceWidth;
  const h = renderer.sourceHeight;
  const buffer = renderer.readPixels(w, renderer.outputHeight, 0);
  const c = g.document.createElement("canvas");
  c.width = w;
  c.height = h;
  c.getContext("2d").putImageData(new g.ImageData(new Uint8ClampedArray(buffer.data.subarray(0, w * h * 4)), w, h), 0, 0);
  return c.toDataURL("image/png").split(",")[1];
}

/**
 * The backward map the renderer would use for `spec` (same recipe building as renderPng), as base64 float32 pairs of
 * normalized source x/y per cell; null when the recipe is neutral.
 */
export function warpField(spec) {
  const recipe = structuredClone(DEFAULT_RECIPE);
  recipe.face = spec.faceRecipe ?? appFace(spec.faceValues);
  if (spec.body) recipe.body = normalizeBody({ ...DEFAULT_BODY, ...state.boundaries, ...spec.body });
  const map = composeWarp(recipe.body, recipe.face, state.detection, recipe.brush);
  if (!map) return null;
  return { width: map.width, height: map.height, heightScale: map.heightScale ?? 1, data: toBase64(new Uint8Array(map.data.buffer)) };
}

/** A face adjustment as the app builds it from neutral: each value set through withFaceValue on DEFAULT_FACE. */
function appFace(values = {}) {
  return Object.entries(values).reduce((face, [key, value]) => withFaceValue(face, key, value), DEFAULT_FACE);
}

function skinPack(skin) {
  const base = buildSkinBase(state.detection, state.raw, skin.selected, skin.scope);
  const texture = skin.texture !== 0 ? buildSkinTexturePack(state.detection, skin.selected, skin.scope) : null;
  return composeSkinPack(base, skin, texture);
}

/** Renders, then runs the detector on the PNG bytes a user would save. */
export async function renderAndDetect(spec, { imageId, kinds }) {
  const png = renderPng(spec);
  const bytes = Uint8Array.from(atob(png), (ch) => ch.charCodeAt(0));
  const detection = await detect({ imageId, source: new Blob([bytes], { type: "image/png" }), kinds });
  return { png, detection };
}

/**
 * Read-only diagnostic probe of the source detection's segmentation planes. For each requested normalized row it
 * reports the span the waist scanner would see on each plane, scanning from cx with the same 0.6/0.45 thresholds as
 * waistContour.ts. Null span means the plane fails the center confidence check on that row.
 */
export function probeSegmentationRows({ rows, cx }) {
  const seg = state.detection?.segmentation;
  if (!seg) return null;
  const { width, height, classes } = seg;
  const person = new Float32Array(width * height);
  for (let i = 0; i < person.length; i += 1) person[i] = Math.max(0, Math.min(1, 1 - classes[0][i]));
  const planes = { clothes: classes[4], bodySkin: classes[2], person };
  return rows.map((value) => {
    const row = Math.max(0, Math.min(height - 1, Math.floor(value * height)));
    const center = Math.max(0, Math.min(width - 1, Math.floor(cx * width)));
    const spans = {};
    for (const [name, plane] of Object.entries(planes)) {
      const at = row * width + center;
      if (!(plane[at] >= 0.6)) { spans[name] = null; continue; }
      let left = center;
      let right = center;
      while (left > 0 && plane[row * width + left - 1] >= 0.45) left -= 1;
      while (right < width - 1 && plane[row * width + right + 1] >= 0.45) right += 1;
      spans[name] = { left: left / width, right: (right + 1) / width, centerConf: plane[at] };
    }
    return { row, spans };
  });
}
