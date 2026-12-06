// Page-side driver of the render golden packer (scripts/retouch-golden/packRender.mjs). Same shape as
// scripts/reference-parity/page-driver.mjs (detect worker + RetouchRenderer on SwiftShader WebGL2, loopback only),
// plus what the warp and skin lanes do not need: a full recipe handed in from Node (color, levels, filter are
// built in one place, so the page can never diverge), the auto color candidates of the measurement record
// (ED-2 input long edge 512) and the combo re-measure
// (grayworld render, then levelsFrom of the small STAGE_FULL render, exactly as the measurement t12 did).
// Nothing here changes the retouch engine.
import { RetouchRenderer, STAGE_FULL, STAGE_RAW } from "../../ui/src/lib/retouch/renderer";
import { computeHistogram } from "../../ui/src/lib/retouch/histogram";
import { neutralToWb, srgbToLinear } from "../../ui/src/lib/retouch/colorMath";
import { skinActive } from "../../ui/src/lib/retouch/skinRecipe";
import { buildSkinBase, composeSkinPack } from "../../ui/src/lib/retouch/skinPack";
import { buildSkinTexturePack } from "../../ui/src/lib/retouch/skinTexturePack";
import { composeRecipeWarp } from "../../ui/src/lib/retouch/warpMap";

const g = globalThis;
const DETECT_TIMEOUT_MS = 120000;
const state = { worker: null, requestId: 0, renderer: null, detection: null, raw: null, sourceBlob: null };
// Auto color constants of the measurement record (color/harness/probe.ts), not the plan's placeholders.
const LEVEL_P = 0.005, MID_TARGET = 0.5, GAMMA_RANGE = [0.6, 1.8];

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

/** Starts the detect worker, detects the source image, and builds the renderer on it. */
export async function boot({ workerFile, sourceUrl, kinds }) {
  state.sourceBlob = await (await fetch(sourceUrl)).blob();
  state.worker = new g.Worker(`/assets/${workerFile}`, { type: "module" });
  await send({ type: "init", assetBase: "/retouch/", maxEdge: 2048, maxSourceBytes: 67108864 });
  const reply = await send({ type: "detect", imageId: "src", source: sourceUrl, kinds });
  state.detection = reply.result;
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
  return { faces: reply.result.faces ? reply.result.faces.length : 0, poses: reply.result.poses ? reply.result.poses.length : 0 };
}

function skinPack(skin) {
  const base = buildSkinBase(state.detection, state.raw, skin.selected, skin.scope);
  const texture = skin.texture !== 0 ? buildSkinTexturePack(state.detection, skin.selected, skin.scope) : null;
  return composeSkinPack(base, skin, texture);
}

// 피부 분석의 입력과 대조용 출력을 분리해 보관한다. raw는 그래픽 축소를 마친 원본이다.
export function setFixedDetection(result) {
  state.detection = result;
  return result.faces?.length ?? 0;
}

export function skinReference({ selected, scope }) {
  const { raw } = state;
  const base = buildSkinBase(state.detection, raw, selected, scope);
  return {
    raw: toBase64(raw.data), width: raw.width, height: raw.height,
    mask: toBase64(base.mask), mask2: toBase64(base.mask2), mask3: toBase64(base.mask3),
    faceWidth: base.masks.faceWidth, mean: base.mean, circleRatio: base.circleRatio,
  };
}

/** Renders the full recipe from Node at the renderer's real output size: the full outputHeight, never a source-height
 * crop — a legs stretch grows the canvas and the V2 golden must verify the grown output (plan 8.2 V2). */
export function renderPng({ recipe }) {
  const renderer = state.renderer;
  renderer.setRecipe(recipe);
  renderer.setWarp(recipe, state.detection);
  renderer.setSkin(recipe.skin, skinActive(recipe.skin) ? skinPack(recipe.skin) : null);
  const w = renderer.sourceWidth;
  // The golden verifies the renderer's real output: the full outputHeight, never a source-height crop (V2 gate).
  const h = renderer.outputHeight;
  const buffer = renderer.readPixels(w, h, 0);
  const c = g.document.createElement("canvas");
  c.width = w;
  c.height = h;
  c.getContext("2d").putImageData(new g.ImageData(new Uint8ClampedArray(buffer.data), w, h), 0, 0);
  return { png: c.toDataURL("image/png").split(",")[1], width: w, height: h };
}

/** The backward map of the exact render recipe; null when neutral (page-driver warpField). */
export function warpField({ recipe }) {
  const map = composeRecipeWarp(recipe, state.detection);
  if (!map) return null;
  return { width: map.width, height: map.height, heightScale: map.heightScale ?? 1, faceRelax: map.faceRelax ?? {}, data: toBase64(new Uint8Array(map.data.buffer)) };
}

const pct = (hist, total, p) => { let a = 0; for (let i = 0; i < 256; i += 1) { a += hist[i]; if (a >= total * p) return i; } return 255; };

function levelsFrom(data) {
  const h = computeHistogram(data);
  const lo = pct(h.luma, h.total, LEVEL_P), hi = pct(h.luma, h.total, 1 - LEVEL_P), med = pct(h.luma, h.total, 0.5);
  const inBlack = lo / 255, inWhite = Math.max(hi / 255, inBlack + 0.01);
  const mn = Math.min(0.99, Math.max(0.01, (med / 255 - inBlack) / (inWhite - inBlack)));
  const gamma = Math.min(GAMMA_RANGE[1], Math.max(GAMMA_RANGE[0], Math.log(mn) / Math.log(MID_TARGET)));
  return { levels: { inBlack, gamma, inWhite, outBlack: 0, outWhite: 1 }, diag: { lo, hi, med } };
}

function grayWorldFrom(data) {
  let r = 0, gg = 0, b = 0, n = 0, skipped = 0;
  const lut = new Float64Array(256);
  for (let i = 0; i < 256; i += 1) lut[i] = srgbToLinear(i / 255);
  for (let i = 0; i < data.length; i += 4) {
    const lum = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    if (data[i + 3] === 0 || lum < 5 || lum > 250) { skipped += 1; continue; }
    r += lut[data[i]]; gg += lut[data[i + 1]]; b += lut[data[i + 2]]; n += 1;
  }
  const mean = [r / n, gg / n, b / n];
  const wb = neutralToWb(mean);
  return { color: { temperature: wb.temperature, tint: wb.tint }, diag: { meanLinear: mean, usedFraction: n / (n + skipped) } };
}

/** The ED-2 auto input: the source downscaled to long edge 512 with canvas 2D high quality (record t12). */
export async function autoDownscale({ longSide }) {
  const bm = await g.createImageBitmap(state.sourceBlob);
  const s = longSide / Math.max(bm.width, bm.height);
  const w = Math.round(bm.width * s), h = Math.round(bm.height * s);
  const cv = g.document.createElement("canvas");
  cv.width = w;
  cv.height = h;
  const cx = cv.getContext("2d", { willReadFrequently: true });
  cx.imageSmoothingQuality = "high";
  cx.drawImage(bm, 0, 0, w, h);
  return { data: cx.getImageData(0, 0, w, h).data, w, h };
}

/** Auto color candidates over the source downscaled to long edge 512 (ED-2): canvas 2D high-quality, as the record did. */
export async function autoValues({ longSide, algo }) {
  const { data, w, h } = await autoDownscale({ longSide });
  if (algo === "levels") { const l = levelsFrom(data); return { algo, ...l, size: [w, h] }; }
  if (algo === "grayworld") { const gw = grayWorldFrom(data); return { algo, ...gw, size: [w, h] }; }
  throw new Error(`algo ${algo}`);
}

/** The combo candidate's levels: render the grayworld recipe, then levelsFrom of the small STAGE_FULL render
 * (record t12). Node rounds the values and renders the final recipe with renderPng, so the manifest recipe and the
 * pixels always carry the same numbers. */
export function comboLevels({ recipe }) {
  const renderer = state.renderer;
  const apply = (r) => { renderer.setRecipe(r); renderer.setWarp(r, state.detection); renderer.setSkin(r.skin, null); };
  apply(recipe);
  const small = renderer.renderSmall(STAGE_FULL);
  const l = levelsFrom(small.data);
  return { levels: l.levels, diag: l.diag };
}
