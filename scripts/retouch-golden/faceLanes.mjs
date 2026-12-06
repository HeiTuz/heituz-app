// The face lanes of the warp golden (F1b..F7 of the mobile M1 plan, 7.6). A lane is [lane, cases, ports]:
//   lane   the manifest lane name (`f4`, `f2a`, ...; runWarp.mjs --lane <name>)
//   cases  its case definitions (casesF<n>.mjs, the shape of the W cases: id, body, faceValues, rightValues, otherFaces, selected, faceFields, detection)
//   ports  the stages the lane opens, by the names faceRoute.mjs gives them: "F3", "F4", "F5", "F6", "F7" or "F2.<group>" (F2.shape, F2.mouth, ...)
// Every stage not listed is not ported: a recipe with a key that stage draws is a refusal (-4) in the manifest, like in the Rust core.
// Case files (casesF<n>.mjs) must not import casesW1.mjs or faceRoute.mjs: those read this list, so that would be an import cycle.
// A lane adds one line here and flips the PORTED switch of its stage file in native/retouch-core/src/face/.
import { F4_CASES } from "./casesF4.mjs";
import { F5_CASES } from "./casesF5.mjs";
import { F6_CASES } from "./casesF6.mjs";
import { F7_CASES } from "./casesF7.mjs";
import { F3_CASES } from "./casesF3.mjs";
import { F2A_CASES } from "./casesF2a.mjs";
import { F2B_CASES } from "./casesF2b.mjs";
import { F2C_CASES } from "./casesF2c.mjs";

import { F8_CASES } from "./casesF8.mjs";

export const FACE_LANES = [["f4", F4_CASES, ["F4"]], ["f5", F5_CASES, ["F5"]], ["f6", F6_CASES, ["F6"]], ["f7", F7_CASES, ["F7"]], ["f3", F3_CASES, ["F3"]], ["f2a", F2A_CASES, ["F2.mouth"]], ["f2b", F2B_CASES, ["F2.brows", "F2.eyes", "F2.nose", "F2.symmetry"]], ["f2c", F2C_CASES, ["F2.shape", "F2.portrait"]], ["f8", F8_CASES, []]];
