// W1 cases (legs and height): the body overrides on top of DEFAULT_BODY. waist and feet are plain recipe numbers, so no detection is needed.
// Values avoid long repeating decimals: tests/rebrand-contract.test.ts rejects a run of four threes in any tracked file.
// A case is { id, body, faceValues?, rightValues?, otherFaces?, selected?, faceFields?, detection? }: body overrides DEFAULT_BODY, faceValues overrides the
// selected face's values (rightValues its unlinked right side, keys given there are unlinked), otherFaces maps a face index to its values (or to
// { values, right, fields }), selected is the selected face index (default 0), faceFields sets or (undefined) removes top-level fields of the selected
// face after normalizeFace (version fields, faceWidthBaseline...); an otherFaces entry's `fields` does the same for it. See extractWarp.mjs.
import { drawsUnported } from "./faceRoute.mjs";

export const W1_CASES = [
  { id: "w1-legs-025", body: { legs: 0.25 } },
  { id: "w1-legs-050", body: { legs: 0.5 } },
  { id: "w1-legs-100", body: { legs: 1 } },
  { id: "w1-height-050", body: { height: 0.5 } },
  { id: "w1-height-100", body: { height: 1 } },
  { id: "w1-legs100-height100", body: { legs: 1, height: 1 } },
  { id: "w1-legs100-waist045-feet085", body: { legs: 1, waist: 0.45, feet: 0.85 } },
  { id: "w1-none", body: {} },
  // Clamps and edges: the sliders are clamped to 0..1 inside the engine, the recipe boundary does not clamp them.
  { id: "w1-legs-over-range", body: { legs: 1.5 } },
  { id: "w1-legs-negative", body: { legs: -0.5 } },
  { id: "w1-legs-tiny", body: { legs: 0.01 } },
  { id: "w1-height-over-range", body: { height: 1.5 } },
  { id: "w1-height-negative", body: { height: -0.5 } },
  { id: "w1-legs100-narrow-span", body: { legs: 1, waist: 0.5, feet: 0.55 } },
  { id: "w1-legs100-waist-below-feet", body: { legs: 1, waist: 0.9, feet: 0.5 } },
  // Tone-only face key: never moves the map and is not a refusal (plan 7.1), in the selected face and in otherFaces.
  { id: "w1-legs100-facehighlight-selected", body: { legs: 1 }, faceValues: { faceHighlight: 50 } },
  { id: "w1-legs100-facehighlight-other", body: { legs: 1 }, otherFaces: { 1: { faceHighlight: 50 } } },
  { id: "w1-facehighlight-only", body: {}, faceValues: { faceHighlight: 50 } },
  { id: "w1-facehighlight-other-only", body: {}, otherFaces: { 2: { faceHighlight: 100 } } },
  // Refusals (-4): each branch of expectedError and of the Rust reader.
  { id: "w1-reject-legshin", body: { legShin: 0.5 } },
  { id: "w1-reject-keepheight", body: { legs: 1, keepHeight: true } },
  { id: "w1-reject-bodywidth", body: { bodyWidth: 0.5, bodyWidthVersion: 1 } },
  { id: "w1-reject-thigh", body: { legs: 1, thigh: 0.2, legWidthVersion: undefined } },
  { id: "w1-reject-waistleft", body: { waistLeft: 0.2 } },
  { id: "w1-reject-legthigh", body: { legThigh: 0.5 } },
  { id: "w1-reject-legsegment", body: { legSegment: 0 } },
  { id: "w1-legs-jaw-nodetect", body: { legs: 1 }, faceValues: { jaw: 20 } },
  { id: "w1-split-face-width-nodetect", body: {}, faceValues: { faceWidth: 20 }, rightValues: { faceWidth: -20 } },
  { id: "w1-legs-other-eye-size-nodetect", body: { legs: 1 }, otherFaces: { 1: { eyeSize: 30 } } },
];

// The Rust core's -4 (unsupported key, lane or v1-excluded field), decided on the TypeScript side from the plan (3.5, 7.1).
export const UNSUPPORTED = -4;

const OLD_LEG_FIELDS = ["waistLeft", "waistRight", "legThigh", "legShin"];

/** Returns UNSUPPORTED when the recipe uses a v1-excluded field or a face key whose stage is not ported (faceRoute.mjs; the stages the FACE_LANES open), else null. */
export function expectedError({ body, face, otherFaces }) {
  if (body.keepHeight === true) return UNSUPPORTED;
  if (OLD_LEG_FIELDS.some((key) => (body[key] ?? 0) !== 0)) return UNSUPPORTED;
  if (body.legSegment !== undefined || body.legReference !== undefined) return UNSUPPORTED;
  // thigh and shank draw as W4 blobs on legWidthVersion 1; on any other version they are the old leg path (plan 3.5).
  if (((body.thigh ?? 0) !== 0 || (body.shank ?? 0) !== 0) && body.legWidthVersion !== 1) return UNSUPPORTED;
  // bodyWidth draws on the ported version 2 only (plan 3.5); at 0 the version does not matter.
  if ((body.bodyWidth ?? 0) !== 0 && body.bodyWidthVersion !== 2) return UNSUPPORTED;
  if (drawsUnported({ face, otherFaces })) return UNSUPPORTED;
  return null;
}
