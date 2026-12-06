import { z } from "zod";

// 버전 붙은 비파괴 편집 레시피. 키 이름의 의미(얼굴·체형·피부 키 목록)는 엔진 어댑터가 검증한다.
// shared는 ui를 import할 수 없고, 데스크톱 렌더러도 이 모듈을 import하지 않는다(zod가 번들에 들어가므로, AGENTS.md:57).
export const EDIT_RECIPE_V1 = "imggen2.editRecipe.v1" as const;
export const EDIT_PIPELINE_V1 = "imggen2.pipe.v1" as const;

const num = z.number();
const slider = num.min(-100).max(100);
const hex64 = z.string().regex(/^[0-9a-f]{64}$/);
const ident = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}$/); // shared/retouchBake.ts와 같은 규칙
const key = z.string().regex(/^[a-zA-Z][a-zA-Z0-9]{0,47}$/);
const values = z.record(key, slider);

const levels = z.object({
  inBlack: num.min(0).max(1), gamma: num.min(0.1).max(10), inWhite: num.min(0).max(1),
  outBlack: num.min(0).max(1), outWhite: num.min(0).max(1),
}).strict();

// exposure는 스톱 단위다(데스크톱 슬라이더 -4..4, 셰이더가 2^exposure를 곱한다). 다른 다섯 키는 -100..100이다.
const color = z.object({
  brightness: slider, contrast: slider, saturation: slider,
  temperature: slider, tint: slider, exposure: num.min(-4).max(4),
}).strict();

/** 자동 후보 4종. 원탭 자동의 기본값은 fourSlider다. */
export const AUTO_CANDIDATES = ["levels", "grayworld", "combo", "fourSlider"] as const;

export const editRecipeV1 = z.object({
  schema: z.literal(EDIT_RECIPE_V1),
  // 순서 표의 이름. 엔진마다 적용 순서가 다르므로(모바일 피부→워프, 데스크톱 워프→피부) 어느 순서인지 이름으로 고정한다.
  pipeline: z.literal(EDIT_PIPELINE_V1),
  colorSpace: z.literal("srgb"),
  source: z.object({
    sha256: hex64, width: z.int().positive(), height: z.int().positive(),
    workingLongEdge: z.int().positive(),
  }).strict(),
  // 같은 패킷이 아니면 같은 사진이 되지 않는다. topology는 shared/retouchBake.ts의 detector.topology와 같은 뜻이다.
  detection: z.object({
    backend: z.enum(["mediapipe", "ig194"]), version: ident, topology: ident, packetSha256: hex64,
  }).strict().nullable(),
  versions: z.object({ face: z.record(key, z.int()), body: z.record(key, z.int()) }).strict(),
  intensity: num.min(0).max(100), // face·body·skin에만 곱한다. color에는 곱하지 않는다.
  color, // 자동으로 채운 값까지 포함한 최종값
  levels: levels.nullable(),
  auto: z.object({
    candidate: z.enum(AUTO_CANDIDATES), algorithm: ident,
    filled: color.partial(), levels: levels.nullable(),
  }).strict().nullable(),
  look: z.object({ id: ident, sha256: hex64, strength: num.min(0).max(100) }).strict().nullable(),
  selectedFace: z.int().min(0).max(63),
  faces: z.record(
    z.string().regex(/^([0-9]|[1-5][0-9]|6[0-3])$/), // selectedFace(0..63)와 같은 범위
    z.object({ values, right: values, unlinked: z.array(key).max(64) }).strict(),
  ),
  body: values, // UI 단위(-100..100). 엔진 단위 = /100 × intensity/100
  // 키별 실제 범위(texture만 -100..100, 나머지 0..100)는 어댑터가 skinStageFromRecipe로 보고한다.
  skin: values,
}).strict();

export type EditRecipe = z.infer<typeof editRecipeV1>;

/** schema 문자열로 해석기를 고른다. 지금은 v1뿐이고, 미래 v2가 와도 v1 해석기는 지우지 않는다. */
export function parseEditRecipe(raw: unknown): EditRecipe {
  const schema = typeof raw === "object" && raw !== null ? (raw as { schema?: unknown }).schema : undefined;
  if (schema === EDIT_RECIPE_V1) return editRecipeV1.parse(raw);
  throw new TypeError(`지원하지 않는 편집 레시피 schema: ${String(schema)}`);
}
