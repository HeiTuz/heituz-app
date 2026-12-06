// The Korean measurement summary (측정결과.md) — the plan's Q1 deliverable "측정 결과 문서": it records the
// machine measurement only and no human verdict; the boards carry the pixels. Split out of qualityBoards.mjs
// so no function exceeds the 50-line rule; the full run and each --only subset write one at `out`.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { FOLD_LIMIT } from "./compareWarp.mjs";

/** Generated-result photos live outside the repo (the '~' sources expanded under SAMPLES_HOME). */
const generatedCount = (measurements) => Object.values(measurements.photos).filter((photo) => photo.source.includes("/exports/")).length;

/** The document header and the run overview: command, engine, photos, external requests, render counts. */
function overviewLines(measurements) {
  const cases = measurements.cases;
  return [
    "# Q1 측정 결과 (판정 미승인)",
    "",
    "> 상태: **판정 미승인**. 이 문서는 기계 측정만 기록하고 사람 판정을 대신하지 않는다. 모든 키 처리는 ED-13/Q39 절차(판정안내.md)를 따른다.",
    "",
    "- 생성 명령: `scripts/isolated.sh env IMGGEN2_CHROMIUM=\"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome\" node --import tsx scripts/retouch-golden/qualityBoards.mjs`",
    "- 엔진: 현재 TypeScript 웹 엔진(esbuild가 ui/src에서 직접 번들) + 검출 워커 ui/dist, headless Chrome SwiftShader WebGL2, 루프백 전용",
    "- 사진: 검출 매니페스트의 저장소 원본 " + (Object.keys(measurements.photos).length - generatedCount(measurements)) + "장 + 측정 기록 생성 결과 전부 " + generatedCount(measurements) + "장(정본 14.2 재사용, 생성 호출 없음). 전체 " + Object.keys(measurements.photos).length + "장",
    "- 외부 네트워크: MediaPipe 통계 POST 시도 " + measurements.externalRequests.length + "건(전부 차단, 실제 송신 0건). 부팅마다 최대 3건이지만 런타임 타이밍에 따라 비결정적이다(직전 두 실행에서 12건·30건)",
    "- 렌더 사례: " + cases.length + "건, 단일 렌더 " + (cases.length + Object.keys(measurements.photos).length + 3 * Object.keys(measurements.q38).length) + "장 (boards/ 는 baseline과의 나란히 보기 조립본, renders/ 는 단일 렌더 원본)",
  ];
}

/** The Korean measurement summary (the plan's Q1 deliverable "측정 결과 문서"); the boards carry the pixels. */
export function writeMeasurementDoc(measurements, { out }) {
  const cases = measurements.cases;
  const fold = cases.filter((entry) => entry.warp && entry.warp.minJacobian !== null && entry.warp.minJacobian <= FOLD_LIMIT);
  const clamped = cases.filter((entry) => entry.clampedToBaseline);
  const unapplied = cases.filter((entry) => entry.unappliedSuspect);
  const noWarpChanged = cases.filter((entry) => entry.warp?.refused && !entry.identicalToBaseline);
  const lines = [
    ...overviewLines(measurements),
    "",
    "## 최소 야코비안 기준(0.3 초과)을 넘지 못한 사례",
    "",
    "기계 측정은 중앙차분(compareWarp.mjs FOLD_LIMIT " + FOLD_LIMIT + ")이다. 이 표의 키는 ED-13 세 갈래 중 (3) 갈래로, 보고 후 빼거나 상한을 낮추는 것은 사용자 승인 뒤이다.",
    "",
    "| 사례 | 최소 야코비안 | 폴드 칸 | 폴드 x범위 | 폴드 y범위 |",
    "|---|---|---|---|---|",
    ...fold.map((entry) => "| " + entry.id + " | " + entry.warp.minJacobian.toFixed(4) + " | " + entry.warp.foldCells + " | " + (entry.warp.foldX ? entry.warp.foldX.join(" ~ ") : "-") + " | " + (entry.warp.foldY ? entry.warp.foldY.join(" ~ ") : "-") + " |"),
    "",
    "## baseline과 픽셀이 같은 렌더 (단극성 클램프)",
    "",
    "단극성 키(cheekPlump, eyeLevel, eyeBalance, faceSymmetry, faceHighlight와 체형 0..1 키)의 -100은 엔진이 0으로 클램프한다. 아래 사례는 그래서 baseline과 같고, 이는 결함이 아니라 해당 키의 하한이 baseline이라는 뜻이다. 보드에서 해당 프레임은 baseline과 같게 보인다.",
    "",
    ...clamped.map((entry) => "- " + entry.id),
    "",
    "단극성 키의 -100 클램프가 아닌 무변화도 있다. 아래는 요청 끝값이 클램프 없이 살아 있는데(effective ±100) baseline과 픽셀이 같은 사례다. 원인은 표 특성이다: faceSymmetry는 옆얼굴 페이드아웃 게이트(face/symmetry.ts:9-15·63의 frontalness)로 의도된 동작이고, neckLeft·neckRight는 목 마스크 가중치 게이트(face/availability.ts:7)가 원인 후보다(정면 사진에서는 같은 키가 적용됐다). ED-13 끝값 확인은 이 사례에서 판정 불가로 둔다(라벨과 이미지가 맞지 않는다).",
    "",
    ...unapplied.map((entry) => "- " + entry.id),
    "",
    "## 워프가 없지만 픽셀이 변하는 사례 (야코비안 대상 아님)",
    "",
    "faceHighlight는 색·조명 효과라 변형 맵이 없다. +100 렌더는 baseline과 픽셀이 다르다(보드에서 확인). 야코비안 기준은 이 키에 적용되지 않는다.",
    "",
    ...noWarpChanged.map((entry) => "- " + entry.id),
    "",
    "## 외부 요청 기록",
    "",
    "- " + measurements.externalRequests.length + "건은 전부 MediaPipe 통계 POST(odml.pa.googleapis.com/v1/log) 시도이고 route.abort로 차단됐다. 시도는 외부 요청 목록에 남지만 실제 송신은 0건이다(본문 전송 차단). 정본 6.6(heituz-mobile-final-design-20261125.md)의 「웹용 MediaPipe(wasm)는 검출기를 닫을 때 통계 POST 3건을 보낸다」와 같은 대상이다. 검출기를 닫을 때마다 3건씩이며 이번 실행(사진 " + Object.keys(measurements.photos).length + "장 부팅)에서 총 " + measurements.externalRequests.length + "건이 시도됐다. packRender.mjs의 KNOWN_ABORTED_HOSTS와 같은 대상이다.",
    "",
    "## Q31·Q38 원본 데이터",
    "",
    "- Q31(A6·B6 두 사람, skin tone 60, scope face vs all): boards/Q31/<사진>.png, 자동 계산값 없음",
    "- Q38(자동 색감, 원본 없음 vs levels vs grayworld vs combo): boards/Q38/<사진>.png, 계산 원값은 measurements.json의 q38 섹션 (levels · grayworld · combo.diag, ED-2 장변 512 입력)",
    "- 사례별 상세(실효값, 렌더 sha256, 크기): measurements.json",
  ];
  writeFileSync(join(out, "측정결과.md"), lines.join("\n") + "\n");
}
