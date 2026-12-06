// W2 cases (upper body, neck and waist length: torsoLength.ts applyTorsoLength). The lane reads pose points 0 (nose), 11 and
// 12 (shoulders) and their visibility, so the cases run on small synthetic poses (in npm test) and on G3 photo detections
// (`.detect.bin`, runWarp.mjs and extractWarp.mjs only). A case is { id, body, detection } with detection null,
// { synthetic: name } or { bin: id, boundaries? }; `boundaries` fills neck/waist/feet from bodyBoundaries(pose) like the
// desktop does, rounded to 3 decimals (tests/rebrand-contract.test.ts rejects a run of four 3 digits in tracked files).
// A body value of undefined drops that key from DEFAULT_BODY (JSON.stringify), which is how older recipes without
// torsoVersion / neckLengthVersion look.

const point = (x, y, visibility) => ({ x, y, z: 0, ...(visibility === undefined ? {} : { visibility }) });

/** A standing person: nose above slightly uneven shoulders; every other point low-visibility filler. */
function standingPose(edit = {}) {
  const pose = Array.from({ length: 33 }, () => point(0.5, 0.5, 0.1));
  pose[0] = point(0.505, 0.1, 0.99);
  pose[11] = point(0.585, 0.205, 0.98);
  pose[12] = point(0.43, 0.195, 0.97);
  for (const [index, value] of Object.entries(edit)) pose[Number(index)] = value;
  return pose;
}

const poseResult = (poses, kinds = ["pose"]) => ({
  imageId: "synthetic", original: { width: 1000, height: 1500 }, input: { width: 1000, height: 1500 },
  kinds, faces: kinds.includes("face") ? [] : null, poses: kinds.includes("pose") ? poses : null, segmentation: null,
});

export const SYNTHETIC_DETECTIONS = {
  standing: () => poseResult([standingPose()]),
  "hidden-shoulder": () => poseResult([standingPose({ 12: point(0.43, 0.195, 0.5) })]),
  "visibility-edge": () => poseResult([standingPose({ 11: point(0.585, 0.205, 0.6), 12: point(0.43, 0.195, 0.6) })]),
  "hidden-nose": () => poseResult([standingPose({ 0: point(0.505, 0.1, 0.3) })]),
  "no-visibility": () => poseResult([standingPose({ 0: point(0.505, 0.1), 11: point(0.585, 0.205), 12: point(0.43, 0.195) })]),
  "nose-below": () => poseResult([standingPose({ 0: point(0.505, 0.25, 0.99) })]),
  "low-shoulders": () => poseResult([standingPose({ 11: point(0.585, 0.485, 0.98), 12: point(0.43, 0.49, 0.97) })]),
  // Front-camera mirror frame: the left shoulder (11) sits at the smaller x.
  "swapped-shoulders": () => poseResult([standingPose({ 11: point(0.43, 0.205, 0.98), 12: point(0.585, 0.195, 0.97) })]),
  "two-people": () => poseResult([standingPose(), standingPose({ 0: point(0.2, 0.3, 0.99), 11: point(0.25, 0.4, 0.98), 12: point(0.15, 0.4, 0.97) })]),
  "empty-poses": () => poseResult([]),
  "face-only": () => poseResult(null, ["face"]),
};

const ALL = { torso: 1, neckLength: 1, waistLength: 1 };
const OLD = { torsoVersion: undefined, neckLengthVersion: undefined };
const standing = { synthetic: "standing" };

export const W2_CASES = [
  // No detection: the shoulder line falls back to body.neck, the whole width moves, and neck length has no head to move.
  { id: "w2-torso-100-nodetect", body: { torso: 1 }, detection: null },
  { id: "w2-neck-100-nodetect", body: { neckLength: 1 }, detection: null },
  { id: "w2-waistlen-100-nodetect", body: { waistLength: 1 }, detection: null },
  { id: "w2-torso-neg100-neck040-nodetect", body: { torso: -1, neck: 0.4 }, detection: null },
  // A visible standing pose, each key and each version path.
  { id: "w2-torso-100", body: { torso: 1 }, detection: standing },
  { id: "w2-torso-neg100", body: { torso: -1 }, detection: standing },
  { id: "w2-torso-050-old", body: { torso: 0.5, ...OLD }, detection: standing },
  { id: "w2-torso-neg100-old", body: { torso: -1, ...OLD }, detection: standing },
  { id: "w2-neck-100", body: { neckLength: 1 }, detection: standing },
  { id: "w2-neck-neg100", body: { neckLength: -1 }, detection: standing },
  { id: "w2-neck-100-old", body: { neckLength: 1, ...OLD }, detection: standing },
  { id: "w2-neck-neg050-old", body: { neckLength: -0.5, ...OLD }, detection: standing },
  { id: "w2-waistlen-100", body: { waistLength: 1 }, detection: standing },
  { id: "w2-waistlen-neg100", body: { waistLength: -1 }, detection: standing },
  { id: "w2-all-100", body: ALL, detection: standing },
  { id: "w2-all-neg100-old", body: { torso: -1, neckLength: -1, waistLength: -1, ...OLD }, detection: standing },
  // Mixed versions: one lane on the old path (version field dropped), the other on v1; both directions.
  { id: "w2-mixed-torso-old-neck-v1", body: { torso: 1, neckLength: 1, torsoVersion: undefined }, detection: standing },
  { id: "w2-mixed-torso-v1-neck-old", body: { torso: 1, neckLength: 1, neckLengthVersion: undefined }, detection: standing },
  // Half values on the v1 path, with the neck going the other way.
  { id: "w2-all-mid-v1", body: { torso: 0.5, neckLength: -0.5, waistLength: 0.5 }, detection: standing },
  // Clamps (unit() inside the engine), a tiny value, and the interplay with the W1 row remap it reads.
  { id: "w2-torso-over-range", body: { torso: 1.5 }, detection: standing },
  { id: "w2-waistlen-under-range", body: { waistLength: -2 }, detection: standing },
  { id: "w2-neck-tiny", body: { neckLength: 0.01 }, detection: standing },
  { id: "w2-all-legs-height", body: { torso: 1, neckLength: -1, waistLength: 1, legs: 1, height: 1 }, detection: standing },
  { id: "w2-torso-neg100-waist060", body: { torso: -1, waist: 0.6, feet: 0.95 }, detection: standing },
  // Pose edge cases: hidden or borderline points, undefined visibility, no head above the shoulders, a span under 0.02,
  // a second person (only the first is read), poses found empty, and poses not requested.
  { id: "w2-all-hidden-shoulder", body: ALL, detection: { synthetic: "hidden-shoulder" } },
  { id: "w2-all-visibility-edge", body: ALL, detection: { synthetic: "visibility-edge" } },
  { id: "w2-neck-torso-hidden-nose", body: { neckLength: 1, torso: 0.5 }, detection: { synthetic: "hidden-nose" } },
  { id: "w2-all-no-visibility", body: ALL, detection: { synthetic: "no-visibility" } },
  { id: "w2-neck-nose-below", body: { neckLength: 1 }, detection: { synthetic: "nose-below" } },
  { id: "w2-torso-low-shoulders", body: { torso: 1 }, detection: { synthetic: "low-shoulders" } },
  { id: "w2-all-swapped-shoulders", body: ALL, detection: { synthetic: "swapped-shoulders" } },
  { id: "w2-all-two-people", body: ALL, detection: { synthetic: "two-people" } },
  { id: "w2-all-empty-poses", body: ALL, detection: { synthetic: "empty-poses" } },
  { id: "w2-all-face-only", body: ALL, detection: { synthetic: "face-only" } },
  // An old waist key still refuses the recipe (-4).
  { id: "w2-reject-waistright", body: { torso: 1, waistRight: 0.5 }, detection: standing },
  // G3 photos (output/retouch-golden/detect): not in npm test.
  { id: "w2-photo-standing-all", body: ALL, detection: { bin: "juri-fullbody-standing", boundaries: true } },
  { id: "w2-photo-standing-neg-old", body: { torso: -1, neckLength: -1, waistLength: -1, ...OLD }, detection: { bin: "juri-fullbody-standing", boundaries: true } },
  { id: "w2-photo-seated-all", body: ALL, detection: { bin: "juri-fullbody-seated", boundaries: true } },
  // Upper-body photos have no ankles, so bodyBoundaries gives nothing; the waist is set by hand below the shoulders (y 0.5..0.53).
  { id: "w2-photo-frontal-neck-torso", body: { neckLength: 1, torso: 0.5, waist: 0.9 }, detection: { bin: "juri-frontal" } },
  { id: "w2-photo-a6-all", body: { ...ALL, waist: 0.9 }, detection: { bin: "A6" } },
];
