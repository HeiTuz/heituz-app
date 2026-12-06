import { referencePathsOf } from "./referencePaths.js";

/**
 * The styling (worn-look) node: a text node variant whose own data (`styling` options + `slots` photos) is enough to build the
 * whole prompt. One contract for the canvas, the engine's reference collector and the CLI; the engine only ever receives plain text.
 */

/** Fixed reference order. The prompt ordinals and the engine's reference list both read this one constant. */
export const STYLING_SLOTS = ["person", "outer", "top", "bottom", "dress", "shoes", "bag", "backdrop"] as const;
export type StylingSlot = typeof STYLING_SLOTS[number];

export const STYLING_SLOT_NAMES: Readonly<Record<StylingSlot, string>> = {
  person: "모델", outer: "아우터", top: "상의", bottom: "하의", dress: "원피스", shoes: "신발", bag: "가방·소품", backdrop: "배경·톤",
};

/** Seedream 5.5 reference cap (lib/providers/registry.ts); over it the run is refused, never trimmed. */
export const STYLING_MAX_REFERENCES = 10;
export const STYLING_FREE_TEXT_MAX = 1000;

export type StylingSlots = Readonly<Partial<Record<StylingSlot, readonly string[]>>>;
/** How the slots are stored on the node: a slot holds its photos as `{ referencePaths }`, and an empty slot has no key. */
export type StylingSlotsData = Partial<Record<StylingSlot, { referencePaths: string[] }>>;

export type StylingOptionKey =
  | "person.height" | "person.bodyType" | "person.hairColor" | "person.emotion"
  | "outer.closure" | "outer.zipper" | "outer.hood" | "outer.sleeve" | "outer.fit"
  | "top.zipper" | "top.hood" | "top.sleeve" | "top.fit"
  | "dress.fit" | "bottom.fallback" | "bottom.hem" | "shoes.fallback" | "bag.carry" | "scene.pose" | "scene.background";

export interface StylingChoice {
  readonly value: string;
  /** `{name}` is the slot name, `{of}` is the owner prefix ("" or "아우터의 ") used when two upper-body slots hold photos. */
  readonly sentence: string;
  /** measured = a measurement showed the model follows it; trial = not measured yet (the UI folds these away). */
  readonly measure: "measured" | "trial";
}

const m = (value: string, sentence: string): StylingChoice => ({ value, sentence, measure: "measured" });
const t = (value: string, sentence: string): StylingChoice => ({ value, sentence, measure: "trial" });

const FIT = [
  m("over", "{name}는 모델 몸보다 넉넉한 오버핏으로 입어 어깨선이 내려오고 품과 소매가 여유 있습니다."),
  m("regular", "{name}는 모델 몸에 딱 맞는 정사이즈로 입었습니다."),
];
const ZIPPER = [m("half", "{of}앞 지퍼를 가슴 아래까지만 올려 위쪽이 벌어져 안에 입은 옷이 보입니다.")];
const HOOD = [m("on", "{of}후드를 머리에 쓰고 있습니다."), m("off", "{of}후드를 쓰지 않고 등 뒤로 넘겼습니다.")];
const SLEEVE = [m("rolled", "{of}양쪽 소매를 팔꿈치까지 걷어 올려 팔뚝이 보입니다."), m("down", "{of}양쪽 소매를 손목까지 내려 입었습니다.")];

/**
 * The sentence table: one place, replaceable once measurements land. The default value is "" ("지정 안 함", no sentence) except
 * where the "" row exists (shoes, pose, background: the measured baseline).
 */
export const STYLING_OPTIONS: Readonly<Record<StylingOptionKey, readonly StylingChoice[]>> = {
  "person.height": [t("short", "모델은 키가 작은 편입니다."), t("average", "모델은 보통 키입니다."), t("tall", "모델은 키가 큰 편입니다.")],
  "person.bodyType": [
    t("skinny", "모델의 체형은 마른 편입니다."), t("slim", "모델의 체형은 슬림합니다."), t("average", "모델의 체형은 보통입니다."),
    t("athletic", "모델의 체형은 탄탄합니다."), t("muscular", "모델의 체형은 근육질입니다."), t("chubby", "모델의 체형은 통통합니다."),
    t("hourglass", "모델의 체형은 모래시계형입니다. 어깨와 엉덩이 너비가 비슷하고 허리가 뚜렷하게 들어갑니다."),
    t("full hourglass", "모델의 체형은 풀 모래시계형입니다. 가슴과 엉덩이가 풍성하고 허리가 작되 자연스럽습니다."),
    t("soft curves", "모델의 체형은 부드러운 곡선형입니다. 가슴·허리·엉덩이 선이 끊기지 않고 완만하게 이어집니다."),
    t("pear", "모델의 체형은 하체형(A)입니다. 어깨가 좁고 엉덩이와 허벅지가 어깨보다 넓습니다."),
    t("inverted triangle", "모델의 체형은 역삼각형(V)입니다. 어깨가 가장 넓고 엉덩이가 좁습니다."),
    t("straight", "모델의 체형은 일자(H)입니다. 어깨, 허리, 엉덩이 너비가 거의 같고 날씬합니다."),
  ],
  "person.hairColor": ["black:검정", "brown:갈색", "blonde:금발", "red:빨강", "silver:은색", "white:흰색"].map((entry) => {
    const [value = "", label = ""] = entry.split(":");
    return t(value, `모델의 머리색은 ${label}입니다.`);
  }),
  "person.emotion": [
    t("neutral", "모델은 무표정입니다."), t("happy", "모델은 행복한 표정입니다."), t("smiling", "모델은 미소 짓고 있습니다."),
    t("joyful", "모델은 즐거운 표정입니다."), t("serious", "모델은 진지한 표정입니다."), t("thoughtful", "모델은 생각에 잠긴 표정입니다."),
    t("confident", "모델은 자신감 있는 표정입니다."), t("surprised", "모델은 놀란 표정입니다."), t("sad", "모델은 슬픈 표정입니다."),
    t("angry", "모델은 화난 표정입니다."), t("shy", "모델은 수줍은 표정입니다."), t("calm", "모델은 차분한 표정입니다."),
  ],
  "outer.closure": [
    m("closed", "{name} 앞판이 서로 맞닿게 단추를 채워 입었습니다."),
    m("open", "{name} 단추를 풀고 앞을 활짝 열어 입어 안에 입은 옷이 보입니다."),
  ],
  "outer.zipper": ZIPPER, "outer.hood": HOOD, "outer.sleeve": SLEEVE, "outer.fit": FIT,
  "top.zipper": ZIPPER, "top.hood": HOOD, "top.sleeve": SLEEVE, "top.fit": FIT,
  "dress.fit": FIT.map((choice) => t(choice.value, choice.sentence)),
  "bottom.fallback": [
    m("slacks", "하의는 검정 슬림 슬랙스를 입었습니다."), m("jeans", "하의는 연청 스트레이트 청바지를 입었습니다."),
    m("skirt", "하의는 검정 미디 스커트를 입었습니다."),
  ],
  "bottom.hem": [t("rolled", "바지 밑단을 발목 위로 한두 번 접어 올려 입었습니다.")],
  "shoes.fallback": [
    m("", "신발은 앞코가 뾰족한 검정 스틸레토 하이힐을 신었습니다."), t("sneakers", "신발은 흰 가죽 스니커즈를 신었습니다."),
    t("boots", "신발은 검정 가죽 앵클부츠를 신었습니다."), t("loafers", "신발은 검정 로퍼를 신었습니다."),
  ],
  "bag.carry": [t("hand", "가방은 손에 들었습니다."), t("shoulder", "가방은 어깨에 멨습니다."), t("cross", "가방은 몸에 크로스로 멨습니다.")],
  "scene.pose": [
    m("", "자연스러운 정면 서 있는 포즈"), t("three-quarter", "전신 3/4 측면, 한 발을 살짝 앞으로 둔 포즈"),
    t("back", "전신 뒷모습, 옷의 뒷면 디테일이 보이게(얼굴은 보이지 않아도 됩니다). 의류 참조에 뒷면 사진이 있으면 그 뒷면을 그대로 따르세요"),
    t("walking", "걷는 중인 전신 컷, 옷자락의 움직임이 보이게"), t("upper", "상반신 컷, 옷의 앞면 디테일이 잘 보이게"),
  ],
  "scene.background": [
    m("", "흰 배경 스튜디오"), t("gray", "연회색 배경 스튜디오"), t("beige", "베이지 배경 스튜디오"), t("street", "도심 거리"),
  ],
};

export const UPPER_POSE = "upper";

export interface Styling {
  readonly person: Readonly<Record<"height" | "bodyType" | "hairColor" | "emotion" | "extra", string>>;
  readonly outer: Readonly<Record<"closure" | "zipper" | "hood" | "sleeve" | "fit", string>>;
  readonly top: Readonly<Record<"zipper" | "hood" | "sleeve" | "fit", string>>;
  readonly dress: Readonly<Record<"fit", string>>;
  readonly bottom: Readonly<Record<"fallback" | "hem", string>>;
  readonly shoes: Readonly<Record<"fallback", string>>;
  readonly bag: Readonly<Record<"carry", string>>;
  readonly scene: Readonly<Record<"pose" | "background", string>>;
  /** Free text and its MPW-polished version; the polished one wins when present. */
  readonly freePrompt: string;
  readonly freePromptRefined: string;
}

export type StylingGroup = Exclude<keyof Styling, "freePrompt" | "freePromptRefined">;
type Group = StylingGroup;

export const STYLING_GROUP_FIELDS: Readonly<Record<Group, readonly string[]>> = {
  person: ["height", "bodyType", "hairColor", "emotion", "extra"],
  outer: ["closure", "zipper", "hood", "sleeve", "fit"],
  top: ["zipper", "hood", "sleeve", "fit"],
  dress: ["fit"], bottom: ["fallback", "hem"], shoes: ["fallback"], bag: ["carry"], scene: ["pose", "background"],
};

export const stylingChoicesOf = (key: string): readonly StylingChoice[] => (STYLING_OPTIONS as Readonly<Record<string, readonly StylingChoice[]>>)[key] ?? [];

const boundedText = (raw: unknown): string => typeof raw === "string" && Array.from(raw).length <= STYLING_FREE_TEXT_MAX ? raw : "";

const isRecord = (raw: unknown): raw is Record<string, unknown> => !!raw && typeof raw === "object" && !Array.isArray(raw);

/** Boundary cleaner: an unknown option value (or a non-string) becomes "" (unspecified); the free-text fields are bounded strings. */
export function stylingOf(raw: unknown): Styling {
  const source = isRecord(raw) ? raw : {};
  const out: Record<string, unknown> = {};
  for (const group of Object.keys(STYLING_GROUP_FIELDS) as Group[]) {
    const part = isRecord(source[group]) ? source[group] : {};
    out[group] = Object.fromEntries(STYLING_GROUP_FIELDS[group].map((field) => {
      const value = part[field];
      if (group === "person" && field === "extra") return [field, boundedText(value)];
      const known = typeof value === "string" && stylingChoicesOf(`${group}.${field}`).some((choice) => choice.value === value);
      return [field, known ? value : ""];
    }));
  }
  out.freePrompt = boundedText(source.freePrompt);
  out.freePromptRefined = boundedText(source.freePromptRefined);
  return out as unknown as Styling;
}

/** Boundary cleaner: keeps a slot only when its path list is valid as a whole (referencePathsOf), otherwise the slot is empty. */
export function stylingSlotsOf(raw: unknown): StylingSlots {
  const source = isRecord(raw) ? raw : {};
  const out: Partial<Record<StylingSlot, readonly string[]>> = {};
  for (const slot of STYLING_SLOTS) {
    const entry = source[slot];
    const paths = isRecord(entry) ? referencePathsOf(entry.referencePaths) : null;
    if (paths) out[slot] = paths;
  }
  return out;
}

/** The reference ordinals the prompt names, one range per filled slot, in the fixed slot order (what the engine sends in the same order). */
export const stylingPlacements = (slotsRaw: unknown): StylingPlacement[] => [...placed(stylingSlotsOf(slotsRaw)).values()];

const ORDINALS = ["첫", "두", "세", "네", "다섯", "여섯", "일곱", "여덟", "아홉", "열"];
const ordinal = (n: number): string => ORDINALS[n - 1] ? `${ORDINALS[n - 1]} 번째` : `${n}번째`;

const countOf = (slots: StylingSlots, slot: StylingSlot): number => slots[slot]?.length ?? 0;

export interface StylingPlacement { readonly slot: StylingSlot; readonly first: number; readonly count: number }
type Placed = StylingPlacement;

/** 1-based ordinal ranges in the fixed slot order; an empty slot takes no ordinal. */
function placed(slots: StylingSlots): Map<StylingSlot, Placed> {
  const out = new Map<StylingSlot, Placed>();
  let next = 1;
  for (const slot of STYLING_SLOTS) {
    const count = countOf(slots, slot);
    if (count > 0) { out.set(slot, { slot, first: next, count }); next += count; }
  }
  return out;
}

export const stylingRefLabel = (p: StylingPlacement): string => p.count === 1 ? ordinal(p.first) : `${ordinal(p.first)}부터 ${ordinal(p.first + p.count - 1)}`;

const sentenceOf = (key: StylingOptionKey, value: string): string | undefined => stylingChoicesOf(key).find((choice) => choice.value === value)?.sentence;

const PRESERVE = "참조의 옷을 그대로 재현하세요. 로고, 글자, 패턴의 위치와 크기, 단추 수, 절개선, 기장, 색을 바꾸지 말고 새 장식이나 글자를 넣지 마세요.";
const ONE_SCENE = "사진 한 장에 한 사람, 한 장면만 담으세요. 화면 분할, 콜라주, 여러 컷 합성은 하지 마세요.";
const FULL_BODY = "머리부터 신발까지 전신이 화면에 다 들어옵니다.";

const ROLE_NAMES: Readonly<Partial<Record<StylingSlot, string>>> = {
  outer: "아우터", top: "상의", bottom: "하의", dress: "원피스", shoes: "신발", bag: "가방(소품)", backdrop: "배경·조명 견본",
};

/** The whole prompt from the node's own data. Sentences are joined by one space, like the measurement scripts. */
export function composeStylingPrompt(stylingRaw: unknown, slotsRaw: unknown): string {
  const styling = stylingOf(stylingRaw);
  const slots = stylingSlotsOf(slotsRaw);
  const at = placed(slots);
  const upper = styling.scene.pose === UPPER_POSE;
  const upperPhotos = (["outer", "top", "dress"] as const).filter((slot) => at.has(slot)).length;
  const fill = (sentence: string, slot: StylingSlot): string => {
    const name = STYLING_SLOT_NAMES[slot];
    return sentence.replaceAll("{name}", name).replaceAll("{of}", upperPhotos >= 2 ? `${name}의 ` : "");
  };
  const state = (slot: StylingSlot, fields: readonly string[]): string[] => !at.has(slot) ? [] : fields.flatMap((field) => {
    const value = (styling[slot as Group] as Readonly<Record<string, string>>)[field] ?? "";
    const sentence = value ? sentenceOf(`${slot}.${field}` as StylingOptionKey, value) : undefined;
    return sentence ? [fill(sentence, slot)] : [];
  });
  const choice = (key: StylingOptionKey, value: string): string[] => {
    const sentence = value ? sentenceOf(key, value) : undefined;
    return sentence ? [sentence] : [];
  };

  const shoes = at.get("shoes");
  const bag = at.get("bag");
  const backdrop = at.get("backdrop");
  const model = at.get("person");
  const roles = [...at.values()].filter((p) => p.slot !== "person").map((p) => `${stylingRefLabel(p)} 참조는 ${ROLE_NAMES[p.slot]}`);
  const free = (styling.freePromptRefined || styling.freePrompt).trim();
  const modelRef = model && model.count > 1 ? `첫 번째부터 ${ordinal(model.count)}` : "첫 번째";
  const parts = [
    ...state("outer", ["closure", "zipper", "hood", "sleeve", "fit"]),
    ...state("top", ["zipper", "hood", "sleeve", "fit"]),
    ...state("dress", ["fit"]),
    ...state("bottom", ["hem"]),
    ...(upper ? [] : [shoes ? `신발은 ${stylingRefLabel(shoes)} 참조의 신발을 신었습니다.` : sentenceOf("shoes.fallback", styling.shoes.fallback) ?? ""]),
    ...(!at.has("bottom") && !at.has("dress") ? choice("bottom.fallback", styling.bottom.fallback) : []),
    ...choice("person.height", styling.person.height), ...choice("person.bodyType", styling.person.bodyType),
    ...choice("person.hairColor", styling.person.hairColor), ...choice("person.emotion", styling.person.emotion),
    ...(styling.person.extra.trim() ? [styling.person.extra.trim()] : []),
    ...(bag ? [`${stylingRefLabel(bag)} 참조의 가방(소품)을 함께 들거나 착용했습니다.`, ...choice("bag.carry", styling.bag.carry)] : []),
    ...(free ? [free] : []),
    ...(model ? [`${modelRef} 참조의 모델이 나머지 참조의 의류를 입은 ${upper ? "상반신" : "전신"} 착용 사진을 만들어 주세요.`] : []),
    ...(roles.length ? [`${roles.join(", ")}입니다.`] : []),
    ...(upper ? [] : [FULL_BODY]),
    `${backdrop ? `${stylingRefLabel(backdrop)} 참조의 배경과 조명 톤` : sentenceOf("scene.background", styling.scene.background) ?? ""}, ${sentenceOf("scene.pose", styling.scene.pose) ?? ""}, 부드러운 확산광.`,
    PRESERVE,
    ONE_SCENE,
  ];
  return parts.filter(Boolean).join(" ");
}

/** A dress cannot be worn with a top or a bottom: while the dress slot holds photos, those two take none (the engine refuses the mix as STYLING_SLOT_CONFLICT). */
export const stylingSlotLocked = (slots: StylingSlots, slot: StylingSlot): boolean => (slot === "top" || slot === "bottom") && countOf(slots, "dress") > 0;

export type StylingProblemCode =
  | "STYLING_SLOT_INVALID" | "STYLING_MODEL_REQUIRED" | "STYLING_GARMENT_REQUIRED" | "STYLING_SLOT_CONFLICT" | "STYLING_DUPLICATE_REFERENCE" | "STYLING_TOO_MANY_REFERENCES";

/** What to refuse before billing. Takes the cleaned slots; every code that applies is returned, in a fixed order. */
export function stylingProblems(slotsRaw: unknown): StylingProblemCode[] {
  const slots = stylingSlotsOf(slotsRaw);
  const has = (slot: StylingSlot): boolean => countOf(slots, slot) > 0;
  const all = STYLING_SLOTS.flatMap((slot) => slots[slot] ?? []);
  const problems: StylingProblemCode[] = [];
  // A slot key is a valid path list of 1..6 photos; an empty slot has no key (an empty list is refused). Anything else would be dropped by the cleaner and billed without its photo.
  if (slotsRaw !== undefined && (!isRecord(slotsRaw) || Object.keys(slotsRaw).some((key) => !Object.hasOwn(slots, key)))) problems.push("STYLING_SLOT_INVALID");
  if (!has("person")) problems.push("STYLING_MODEL_REQUIRED");
  if (!(["outer", "top", "bottom", "dress"] as const).some(has)) problems.push("STYLING_GARMENT_REQUIRED");
  if (has("dress") && (has("top") || has("bottom"))) problems.push("STYLING_SLOT_CONFLICT");
  if (new Set(all).size !== all.length) problems.push("STYLING_DUPLICATE_REFERENCE");
  if (all.length > STYLING_MAX_REFERENCES) problems.push("STYLING_TOO_MANY_REFERENCES");
  return problems;
}

/** Every code a styling run can be refused with before billing: the node's own problems, the ones the plan adds, and a video fed by a styling node. The app words each one. */
export const STYLING_REFUSAL_CODES = [
  "STYLING_SLOT_INVALID", "STYLING_MODEL_REQUIRED", "STYLING_GARMENT_REQUIRED", "STYLING_SLOT_CONFLICT", "STYLING_DUPLICATE_REFERENCE",
  "STYLING_TOO_MANY_REFERENCES", "STYLING_EXTRA_INPUTS", "STYLING_PROMPT_STALE", "STYLING_REFERENCE_SHIFTED", "STYLING_VIDEO_UNSUPPORTED",
] as const;

/** A node with either `styling` or `slots` is a styling node, so one with only slots is never sent as plain text without its photos. */
export const isStylingNodeData = (data: Readonly<Record<string, unknown>>): boolean => data.styling !== undefined || data.slots !== undefined;

export interface StylingSlotInput {
  readonly nodeId: string;
  readonly elementId: null;
  readonly missing: false;
  readonly name: string;
  readonly referencePaths: readonly string[];
}

/** The filled slots as direct element inputs in the fixed slot order ('<node id>#<slot>'); the engine puts them first. */
export function stylingSlotInputs(nodeId: string, slotsRaw: unknown): StylingSlotInput[] {
  const slots = stylingSlotsOf(slotsRaw);
  return STYLING_SLOTS.flatMap((slot) => {
    const referencePaths = slots[slot];
    return referencePaths ? [{ nodeId: `${nodeId}#${slot}`, elementId: null, missing: false as const, name: STYLING_SLOT_NAMES[slot], referencePaths }] : [];
  });
}
