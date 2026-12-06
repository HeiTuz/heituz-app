// V2 cases (plan 8.2 V2): the web engine's warp render over real W-lane variations — height and legs (W1) on the
// standing photo whose pose fills the automatic body boundaries, a strong face edit on the frontal closeup, and the
// combination of both (body plus face, edges included). packRender.mjs stores the displacement map the engine used as
// f32 bytes (TypeScript composeWarp and the Rust golden_dump) with the f32 heightScale next to each PNG.
// A case is { id, lane: "v2", photo, body?, faceValues? }: body patches the recipe body on top of DEFAULT_BODY plus the
// photo's automatic boundaries, faceValues set values on the selected face through withFaceValue (as a new edit does).
export const V2_CASES = [
  { id: "r2-standing-legs-100", lane: "v2", photo: "juri-fullbody-standing", body: { legs: 1 } },
  { id: "r2-standing-height-100", lane: "v2", photo: "juri-fullbody-standing", body: { height: 1 } },
  { id: "r2-standing-legs-height-100", lane: "v2", photo: "juri-fullbody-standing", body: { legs: 1, height: 1 } },
  { id: "r2-frontal-face-strong", lane: "v2", photo: "juri-frontal", faceValues: { jaw: 100, faceWidth: -100, eyeSize: 50 } },
  { id: "r2-standing-combo", lane: "v2", photo: "juri-fullbody-standing", body: { legs: 1 }, faceValues: { jaw: 100, faceWidth: -100, eyeSize: 50 } },
];
