// Fits face feature blobs to the reference face flow of the keys the contour rule and the handles cannot reproduce, so the
// engine (ui/src/lib/retouch/face/featureBlobs.ts) draws the measured displacement around the face landmarks.
//   node --import tsx scripts/fit-reference-face-blobs.mjs <flow-dir> [--only browThickness,eyeWidth] [--v4] [--emit ui/src/lib/retouch/face/referenceFeatureBlobs.ts]
// <flow-dir> is the output of the reference face-flow measurement (report.json with the original's landmarks,
// <name>-<m|p>100.flow.json). Geometry is in face/featureBlobGeometry.ts; the solve is scripts/reference-parity/blobfit.mjs.
// Ends listed in SKIP are left to the handles.
// Keys in FACE_BLOB_SPECS_V4 (featureVersion 4) are fitted after despike(); --emit keeps the generated values of every
// key not fitted in this run, so --only refits one key without touching the others.
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { FACE_BLOB_SPECS, FACE_BLOB_SPECS_V4, faceBlobFrames } from "../ui/src/lib/retouch/face/featureBlobGeometry.ts";
import { REFERENCE_FEATURE_BLOBS, REFERENCE_FEATURE_BLOBS_V4 } from "../ui/src/lib/retouch/face/referenceFeatureBlobs.ts";
import { cellsOf, createBlobFitter, emitLine } from "./reference-parity/blobfit.mjs";

const args = process.argv.slice(2);
const dir = resolve(args[0] ?? "output/face-flow-base");
const option = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const only = option("--only") ? new Set(option("--only").split(",")) : null;
const emit = option("--emit");
/** Fit only the featureVersion 4 specs (foreheadHeight has a version 2 spec too, which this leaves as generated). */
const v4Only = args.includes("--v4");
/** Key ends whose fitted blobs did not beat the handle in the engine measurement; filled after the first fit. */
const SKIP = new Set(JSON.parse(option("--skip-json") ?? "[]"));
/** Paired blobs keep their centre this far (face widths) on their own side of the nose line; centre blobs stay on it. */
const MIN_SIDE = 0.02;
const CENTRE = 0.03;
/** despike: a cell needs this many valid cells in its 5x5 neighbourhood, and may differ from their median by this much. */
const MIN_NEIGHBOURS = 3;
const SPIKE_PX = 2;

const report = JSON.parse(await readFile(join(dir, "report.json"), "utf8"));
const points = report.landmarks.map(([x, y]) => ({ x, y }));
const nose = points[168];

function allowed(placement) {
  const frames = faceBlobFrames(points, placement.spec, placement.ou, placement.ov);
  if (!frames.length) return false;
  if ("center" in placement.spec) return Math.abs(placement.ou) <= CENTRE;
  return frames.every((frame) => (frame.cx - nose.x) * frame.eu.x + (frame.cy - nose.y) * frame.eu.y >= MIN_SIDE * frame.h);
}

const fitter = createBlobFitter({
  frames: (spec, ou, ov) => faceBlobFrames(points, spec, ou, ov),
  allowed, ridge: 1e-4, magnitudeFloor: 0.85, fine: 0.0125, minRadius: 0.04,
  coarse: Array.from({ length: 13 }, (_, i) => -0.3 + i * 0.05),
  radii: [0.04, 0.06, 0.08, 0.1, 0.13, 0.16, 0.2, 0.25],
});

const median = (values) => {
  const s = [...values].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

/**
 * Block matching leaves single cells that disagree with everything around them (an isolated match, or a jump of many
 * pixels inside a smooth field); a small blob would bend the template to them. A cell is dropped when fewer than
 * MIN_NEIGHBOURS valid cells surround it, or when it is farther than max(SPIKE_PX, |median|) from their median move.
 */
function despike(flow) {
  const valid = Uint8Array.from(flow.valid);
  let dropped = 0;
  for (let k = 0; k < flow.dx.length; k += 1) {
    if (!flow.valid[k]) continue;
    const col = k % flow.cols, row = Math.floor(k / flow.cols), xs = [], ys = [];
    for (let j = -2; j <= 2; j += 1) for (let i = -2; i <= 2; i += 1) {
      const c = col + i, r = row + j, n = r * flow.cols + c;
      if ((i || j) && c >= 0 && r >= 0 && c < flow.cols && r < flow.rows && flow.valid[n]) { xs.push(flow.dx[n]); ys.push(flow.dy[n]); }
    }
    const mx = xs.length ? median(xs) : 0, my = ys.length ? median(ys) : 0;
    if (xs.length >= MIN_NEIGHBOURS && Math.hypot(flow.dx[k] - mx, flow.dy[k] - my) <= Math.max(SPIKE_PX, Math.hypot(mx, my))) continue;
    valid[k] = 0;
    dropped += 1;
  }
  return { flow: { ...flow, valid }, dropped };
}

async function fitAll(specs, robust) {
  const fitted = {};
  for (const [key, spec] of Object.entries(specs)) {
    if (only && !only.has(key)) continue;
    for (const [end, sign] of [["negative", "m"], ["positive", "p"]]) {
      if (SKIP.has(`${key}:${end}`)) continue;
      const raw = JSON.parse(await readFile(join(dir, `${spec.reference}-${sign}100.flow.json`), "utf8"));
      const { flow, dropped } = robust ? despike(raw) : { flow: raw, dropped: 0 };
      const result = fitter.fitEnd(cellsOf(flow, report.size), spec.blobs);
      if (!result) { console.log(key, end, "no placement"); continue; }
      (fitted[key] ??= {})[end] = result.blobs;
      console.log(key, end, `${robust ? `despiked ${dropped} ` : ""}explained ${result.explained.toFixed(3)} magnitude ${result.ratio.toFixed(2)} gain ${result.gain.toFixed(2)}`, JSON.stringify(result.blobs));
    }
  }
  return fitted;
}

const fitted = v4Only ? {} : await fitAll(FACE_BLOB_SPECS, false);
const fittedV4 = await fitAll(FACE_BLOB_SPECS_V4, true);
const merged = (current, fresh, specs) => Object.entries({ ...current, ...fresh })
  .filter(([key]) => key in specs).map(([key, ends]) => emitLine(key, ends)).join("\n");

if (emit) {
  await writeFile(resolve(emit), `// Generated by scripts/fit-reference-face-blobs.mjs from the reference build 718 face exports.
// Per key and slider end, the fitted values of each blob in FACE_BLOB_SPECS order (featureBlobGeometry.ts). A missing end
// keeps the key's handle there. Do not edit.
import type { FaceKey } from "../faceKeys";
import type { FittedBlob } from "./featureBlobGeometry";

export const REFERENCE_FEATURE_BLOBS: Partial<Record<FaceKey, Partial<Record<"negative" | "positive", FittedBlob[]>>>> = {
${merged(REFERENCE_FEATURE_BLOBS, fitted, FACE_BLOB_SPECS)}
};

/** featureVersion 4: the same per FACE_BLOB_SPECS_V4, fitted on despiked flows. */
export const REFERENCE_FEATURE_BLOBS_V4: Partial<Record<FaceKey, Partial<Record<"negative" | "positive", FittedBlob[]>>>> = {
${merged(REFERENCE_FEATURE_BLOBS_V4, fittedV4, FACE_BLOB_SPECS_V4)}
};
`);
}
