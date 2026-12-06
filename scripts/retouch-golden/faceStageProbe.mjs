// Probe for the face stage map (F0): runs the TypeScript engine's composeWarp and reports which stage of applyFaceWarp
// (ui/src/lib/retouch/faceWarp.ts) was called and which one changed the map. The engine is not edited and not re-implemented: the stage
// entry points faceWarp.ts imports are replaced through node:test mock.module by pass-through spies (same arguments, same result), and
// Math.sin, cos, ... are replaced by counters that call the original. This file needs --experimental-test-module-mocks and an engine
// loader (`node --experimental-test-module-mocks --import tsx`); tests/retouch-golden-face-stage-map.test.ts and faceStageMap.mjs import it.
//
// Stage names (the order applyFaceWarp calls them): person (buildMotionWeights), size (applyFaceSizeWarp), contour (applyContourRule),
// blobs (applyFeatureBlobs), handles (buildFaceHandles, then the private applyHandleGroup calls, seen as the gap before the next spy),
// rigid (applyRigidFeatures), head (applyHeadContourWarp), relax (relaxFolds).
import { mock } from "node:test";
import { createHash } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";

if (typeof mock.module !== "function") {
  throw new Error("faceStageProbe.mjs needs --experimental-test-module-mocks (scripts/run-tests.mjs passes it); never skip");
}

const RETOUCH = new URL("../../ui/src/lib/retouch/", import.meta.url);
const href = (path) => pathToFileURL(fileURLToPath(new URL(path, RETOUCH))).href;

/** Math functions counted per stage. hypot, sqrt, round, min and max are not here: the plan ports them by their own rules (3.4). */
const TRANSCENDENTAL = ["sin", "cos", "tan", "asin", "acos", "atan", "atan2", "sinh", "cosh", "tanh", "asinh", "acosh", "atanh", "exp", "expm1", "log", "log1p", "log2", "log10", "pow", "cbrt"];

let run = null;

const same = (a, b) => Buffer.compare(Buffer.from(a.buffer, a.byteOffset, a.byteLength), Buffer.from(b.buffer, b.byteOffset, b.byteLength)) === 0;
const hash = (data) => createHash("sha256").update(Buffer.from(data.buffer, data.byteOffset, data.byteLength)).digest("hex").slice(0, 16);

function segment(name, before, after) {
  if (!same(before, after)) run.changed.add(name);
}

function enter(name, data, before) {
  const snap = data.slice();
  if (run.last !== null) segment(run.gap, run.last, snap);
  else if (before) segment(run.gap, before, snap);
  else { run.first = snap; run.firstGap = run.gap; }
  if (before && run.first) segment(run.firstGap, before, run.first);
  run.last = snap;
  run.stage = name;
  run.called.push(name);
}

function exit(name, data) {
  const snap = data.slice();
  segment(name, run.last, snap);
  run.last = snap;
  run.stage = "other";
  run.gap = "gap";
}

/** Wraps a stage that mutates the map it gets first. */
const dataStage = (name, real) => (data, ...rest) => {
  if (!run) return real(data, ...rest);
  enter(name, data);
  try { return real(data, ...rest); } finally { exit(name, data); }
};

const relaxStage = (real) => (data, before, ...rest) => {
  if (!run) return real(data, before, ...rest);
  enter("relax", data, before);
  const gain = real(data, before, ...rest);
  exit("relax", data);
  run.gain = gain;
  return gain;
};

const personStage = (real) => (...args) => {
  if (!run) return real(...args);
  run.stage = "person";
  const grid = real(...args);
  run.personSha = hash(grid.w);
  run.called.push("person");
  run.stage = "other";
  // The same grid with a getter on `w`: which stage samples the person weights shows as the stage running when `w` is read.
  const spy = { ...grid };
  Object.defineProperty(spy, "w", { get() { run.person.add(run.stage); return grid.w; }, enumerable: true });
  return spy;
};

const handleStage = (real) => (...args) => {
  if (!run) return real(...args);
  run.stage = "handles";
  const handles = real(...args);
  run.builds += 1;
  run.called.push("handles");
  run.handles.push(...handles.map((h) => `${h.controlId ?? ""}|${h.maskKind ?? "-"}|${h.group ?? "-"}`));
  run.gap = "handles";
  return handles;
};

for (const name of TRANSCENDENTAL) {
  const original = Math[name];
  Math[name] = function counted(...args) {
    if (run) (run.fn[run.stage] ??= new Set()).add(name);
    return original.apply(Math, args);
  };
}

const load = (path) => import(href(path));
const modules = {
  foldGuard: await load("face/foldGuard.ts"), headContourMesh: await load("face/headContourMesh.ts"), rigidFeatures: await load("face/rigidFeatures.ts"),
  registry: await load("face/registry.ts"), weights: await load("face/weights.ts"), faceSizeMesh: await load("face/faceSizeMesh.ts"),
  referenceContourRule: await load("face/referenceContourRule.ts"), featureBlobs: await load("face/featureBlobs.ts"),
};
const spies = {
  foldGuard: { relaxFolds: relaxStage }, headContourMesh: { applyHeadContourWarp: (f) => dataStage("head", f) },
  rigidFeatures: { applyRigidFeatures: (f) => dataStage("rigid", f) }, registry: { buildFaceHandles: handleStage },
  weights: { buildMotionWeights: personStage }, faceSizeMesh: { applyFaceSizeWarp: (f) => dataStage("size", f) },
  referenceContourRule: { applyContourRule: (f) => dataStage("contour", f) }, featureBlobs: { applyFeatureBlobs: (f) => dataStage("blobs", f) },
};
for (const [file, replaced] of Object.entries(spies)) {
  const exports = { ...modules[file], ...Object.fromEntries(Object.entries(replaced).map(([fn, wrap]) => [fn, wrap(modules[file][fn])])) };
  mock.module(href(`face/${file}.ts`), { exports });
}

const { composeWarp } = await load("warpMap.ts");
const { DEFAULT_BODY } = await load("bodyWarp.ts");

const names = (set) => [...set].sort();

/** composeWarp on one face recipe and detection, with what the spies saw. `shown` is false when the engine drew no map (tone-only recipe). */
export function probe(face, detection) {
  run = { stage: "other", gap: "gap", last: null, first: null, firstGap: "gap", called: [], changed: new Set(), person: new Set(), fn: {},
    handles: [], builds: 0, gain: null, personSha: null };
  const seen = run;
  let warp;
  try { warp = composeWarp(DEFAULT_BODY, face, detection, [], undefined); } finally { run = null; }
  if (warp !== null && seen.called.length === 0) throw new Error("no spy fired: the engine was imported before faceStageProbe.mjs installed them");
  const fn = Object.fromEntries(Object.entries(seen.fn).map(([stage, set]) => [stage, names(set)]));
  return {
    shown: warp !== null,
    reached: seen.called.length > 0,
    called: [...new Set(seen.called)],
    changed: names(seen.changed),
    person: names(seen.person),
    fn,
    handles: seen.handles,
    handleBuilds: seen.builds,
    gain: seen.gain,
    personSha: seen.personSha,
    mapSha: warp ? hash(warp.data) : null,
  };
}
