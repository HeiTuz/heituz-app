import { FACE_KEYS, type FaceAdjustment, type OtherFaces } from "./faceKeys";
import { SKIN_SUPPORTED_KEYS } from "./skinRecipe";
import type { RetouchRecipe } from "./recipe";

const BODY_AMOUNTS = ["torso", "neckLength", "waistLength", "headSize", "height", "shoulder", "trapezius", "neckWidth", "chest", "pelvis", "arm", "legs", "bodyWidth", "waistLeft", "waistRight", "thigh", "shank", "waistContourLeft", "waistContourRight"] as const;

/**
 * What the master slider moves, as one string: the selected face, the other faces, the skin and the body amounts. A change in
 * any of them (another face's values included) is a change the master has to see, or it would restore over it.
 */
export function portraitMasterKey(recipe: RetouchRecipe): string {
  return JSON.stringify([recipe.face, recipe.otherFaces ?? {}, recipe.skin, BODY_AMOUNTS.map((key) => recipe.body[key] ?? 0), recipe.body.headSizeFace ?? null, recipe.body.waistContourLinked ?? true]);
}

const scaled = (value: number, scale: number): number => (scale === 1 ? value : scale === 0 ? 0 : Math.round(value * scale));

/**
 * `source`'s face values (both sides) and its width baseline scaled by `scale`, written onto `onto`: the selected face is the
 * baseline's values on the current face, an other face is its own baseline on itself.
 */
function scaleFace(source: FaceAdjustment, scale: number, onto: FaceAdjustment): FaceAdjustment {
  const values = { ...source.values };
  const right = { ...source.right };
  for (const key of FACE_KEYS) {
    values[key] = scaled(values[key], scale);
    const side = right[key];
    if (side !== undefined) right[key] = scaled(side, scale);
  }
  const face: FaceAdjustment = { ...onto, values, right };
  const snapshot = source.faceWidthBaseline;
  if (snapshot) {
    if (scale === 1) face.faceWidthBaseline = snapshot;
    else if (scale === 0) delete face.faceWidthBaseline;
    else face.faceWidthBaseline = {
      left: { value: Math.round(snapshot.left.value * scale), version: snapshot.left.version },
      right: { value: Math.round(snapshot.right.value * scale), version: snapshot.right.version },
    };
  } else {
    delete face.faceWidthBaseline;
  }
  return face;
}

/**
 * The recipe with the portrait work (every face, the skin, the body amounts) at `amount` percent of `baseline`. Every face that
 * has values goes down together: the selected one and each of `otherFaces`. (Owner decision for the P3 screen wiring, taken by
 * the orchestrator on 2026-11-14 over the engine note that left the other faces alone.) A recipe with one face comes out exactly
 * as it did before the other faces were scaled.
 */
export function withPortraitMaster(baseline: RetouchRecipe, amount: number, current: RetouchRecipe = baseline): RetouchRecipe {
  const scale = Math.max(0, Math.min(100, amount)) / 100;
  if (scale === 1 && current === baseline) return baseline;
  const skin = { ...current.skin };
  for (const key of SKIN_SUPPORTED_KEYS) skin[key] = scale === 1 ? baseline.skin[key] : Math.round(baseline.skin[key] * scale);
  const body = { ...current.body };
  for (const key of BODY_AMOUNTS) {
    body[key] = (baseline.body[key] ?? 0) * scale;
  }
  if (baseline.body.headSizeFace !== undefined) body.headSizeFace = baseline.body.headSizeFace;
  const face = scaleFace(baseline.face, scale, current.face);
  const others = Object.entries(baseline.otherFaces ?? {});
  if (others.length === 0) return { ...current, face, skin, body };
  const otherFaces: OtherFaces = {};
  for (const [index, other] of others) otherFaces[Number(index)] = scaleFace(other, scale, other);
  return { ...current, face, otherFaces, skin, body };
}
