// 레시피 사다리 사례(설계 1부 D-6). 한 사례는 사진 하나, 그 사진의 검출 패킷(.detect.bin) 하나, 그리고 가장 높은 단계의
// 편집 의도(모바일 EditValues, UI 값)다. 단계별 누적 편집은 ladder()가 만든다.
//   R0 항등 -> R1 워프(얼굴·체형) -> R2 +피부 -> R3 +수동 색 -> R4a +자동 levels -> R4b +자동 fourSlider
// 앞 단계와 같아지는 단계(예: 얼굴·체형이 없는 사진의 R1)는 만들지 않는다. 입력은 renderCasesV1.mjs와 같은 사진이다.
const GENERATED = "~/exports/imggen2-mobile-spec-probe-20261125/generated";
const SKIN = { smooth: 50, texture: -20, sharpness: 20, shine: 30, eyeBrightness: 30, whitesCleanse: 30, lipMakeup: 20 };
const COLOR = { brightness: 15, contrast: 10, saturation: 12, temperature: 8 };

/** detect가 null이면 검출 없이(차트) 색 단계만 돈다. selectedFace는 앱이 선택한 얼굴 index다. */
export const RECIPE_CASES = [
  { id: "juri-frontal", source: "references/retouch-reference/originals/juri-frontal.png", detect: "juri-frontal", selectedFace: 0,
    face: { 0: { jaw: 60, faceWidth: -50, eyeSize: 30 } }, body: {}, skin: SKIN, color: COLOR },
  { id: "chart24", source: "~/exports/imggen2-mobile-spec-probe-20261125/color/samples/chart_srgb.png", detect: null, selectedFace: 0,
    face: {}, body: {}, skin: {}, color: COLOR },
  { id: "A3", source: `${GENERATED}/A3.png`, detect: "A3", selectedFace: 0,
    face: { 0: { jaw: 40, faceWidth: -30, eyeSize: 20 } }, body: {}, skin: SKIN, color: COLOR },
  { id: "B3", source: `${GENERATED}/B3.png`, detect: "B3", selectedFace: 0,
    face: { 0: { faceWidth: -40, eyeSize: 25 } }, body: {}, skin: SKIN, color: COLOR },
  // 두 얼굴. 0번은 선택 얼굴(피부도 이 얼굴), 1번은 앱의 otherFaces 경로를 탄다.
  { id: "A6", source: `${GENERATED}/A6.png`, detect: "A6", selectedFace: 0,
    face: { 0: { jaw: 50, eyeSize: 30 }, 1: { faceWidth: -40, noseWidth: -30 } }, body: {}, skin: SKIN, color: COLOR },
  { id: "juri-fullbody-standing", source: "references/retouch-reference/originals/juri-fullbody-standing.png", detect: "juri-fullbody-standing", selectedFace: 0,
    face: { 0: { jaw: 40 } }, body: { legs: 60, height: 40 }, skin: SKIN, color: COLOR },
];

const hasKeys = (values) => Object.values(values).some((group) => Object.keys(group).length > 0);

/** 사례의 누적 편집 목록 [{ stage, edit }]. edit는 모바일 EditValues다. neutral은 항등 편집이다. */
export function ladder(entry, neutral) {
  const warp = { ...neutral, face: entry.face, body: entry.body };
  const skin = { ...warp, skin: entry.skin };
  const color = { ...skin, color: { ...neutral.color, ...entry.color } };
  const steps = [["R0", neutral]];
  if (hasKeys({ ...entry.face, ...{ body: entry.body } })) steps.push(["R1", warp]);
  if (Object.keys(entry.skin).length > 0) steps.push(["R2", skin]);
  steps.push(["R3", color], ["R4a", { ...color, auto: "levels" }], ["R4b", { ...color, auto: "fourSlider" }]);
  return steps.map(([stage, edit]) => ({ stage, edit }));
}
