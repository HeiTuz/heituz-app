import type { NodeTemplateRecord } from "./nodeTemplateStore.js";
import { composeStylingPrompt, stylingOf } from "../shared/workflow/styling.js";

type Node = NodeTemplateRecord["graph"]["nodes"][number];
type Edge = NodeTemplateRecord["graph"]["edges"][number];

/**
 * Fashion product-shot and lookbook starters. Every image node is pinned to the credit Seedream 5.5 lane, with a ratio, tier
 * and png that lib/cloud/kieTask.ts accepts, so the job can take the KIE route. The helpers are local on purpose:
 * nodeTemplateSeeds.ts imports this file, so importing its private helpers back would be a cycle.
 *
 * Reference nodes stay empty. `data.kind` (garment, model, swatch, tone, source) is the role label that `kind:<x>` selectors in
 * CLI/MCP edits match, and `elementName` is the Korean title the app shows until a photo is loaded. Roles that take exactly one
 * photo come first in the img order, so a prompt can say "first reference" and "the rest" however many photos the open role takes.
 */

const PRESERVE = "참조의 옷을 그대로 재현하세요. 로고, 글자, 패턴의 위치와 크기, 단추 수, 절개선, 기장, 색을 바꾸지 말고 새 장식이나 글자를 넣지 마세요.";

const CREDIT_NOTE = "크레딧 레인: Seedream 5.5 크레딧을 씁니다. 실행 전에 금액을 확인하고 spendCap 승인을 받아야 합니다.";

const reference = (id: string, kind: string, elementName: string, x: number, y: number): Node =>
  ({ id, type: "elementReferenceNode", position: { x, y }, data: { kind, elementName, nodeType: "element-reference", elementId: null, missing: true, refCount: 0 } });

const text = (id: string, prompt: string, x: number, y: number): Node =>
  ({ id, type: "textNode", position: { x, y }, data: { nodeType: "text-input", prompt } });

const image = (id: string, size: string, n: number, inputCount: number, x: number, y: number): Node =>
  ({ id, type: "imageNode", position: { x, y }, data: {
    kind: "generator", provider: "fal", model: "seedream-5-5", size, n, inputCount, prompt: "",
    workflowDraft: { version: 1, presetIds: [], insertedPrompts: [], requestOptions: { quality: "medium", size, format: "png" }, promptMode: "direct" },
  } });

const save = (id: string, x: number, y: number): Node => ({ id, type: "imageSaveNode", position: { x, y }, data: { nodeType: "image-save" } });

const edge = (source: string, sourceHandle: string, target: string, targetHandle: string): Edge =>
  ({ id: `${source}-${target}-${targetHandle}`, source, target, sourceHandle, targetHandle });

/** One image node fed by `refs` (img1..imgN in order), its own prompt node, and its own save node. */
function shot(id: string, refs: readonly string[], prompt: string, y: number): { nodes: Node[]; edges: Edge[] } {
  return {
    nodes: [text(`${id}-prompt`, prompt, 280, y + 260), save(`${id}-save`, 1160, y)],
    edges: [
      ...refs.map((ref, index) => edge(ref, "refs", id, `img${index + 1}`)),
      edge(`${id}-prompt`, "prompt-out", id, "prompt-in"),
      edge(id, "images-out", `${id}-save`, "images-in"),
    ],
  };
}

function seed(id: string, name: string, description: string, nodes: Node[], edges: Edge[], tags: string[], expectedTerminalResults: number): NodeTemplateRecord {
  return {
    id, name, description, source: "seed",
    graph: { nodes, edges, viewport: { x: 0, y: 0, zoom: 1 }, manifest: { requiredPlaceholders: [], expectedTerminalResults } },
    tags: ["fashion", ...tags], version: 1, createdAt: 0, updatedAt: 0,
  };
}

const wear = seed("seed-fashion-wear", "패션 착용컷 · Seedream 5.5 · 3:4 · 4장",
  `${CREDIT_NOTE} 모델 사진을 model 노드(모델)에, 의류 사진을 garment 노드(의류)에 붙이면 모델이 그 옷을 입은 3:4 착용컷 4장을 만들어 저장합니다. 권장 장수: 모델 1장과 의류 1~6장(앞·뒤·디테일), 합계 10장 이하. CLI·MCP 편집은 kind:garment, kind:model 로 지정합니다. 결과는 원본 의류와 나란히 놓고 로고·단추·절개선이 같은지 확인한 컷만 쓰세요.`, [
    reference("model", "model", "모델", 0, 0),
    reference("garment", "garment", "의류", 0, 260),
    text("prompt", `첫 번째 참조의 모델이 나머지 참조의 의류를 입은 전신 착용 사진을 만들어 주세요. 흰 배경 스튜디오, 자연스러운 정면 서 있는 포즈, 부드러운 확산광. ${PRESERVE}`, 280, 520),
    image("generate", "fal:3:4:1.5K", 4, 2, 560, 0),
    save("save", 1160, 0),
  ], [
    edge("model", "refs", "generate", "img1"),
    edge("garment", "refs", "generate", "img2"),
    edge("prompt", "prompt-out", "generate", "prompt-in"),
    edge("generate", "images-out", "save", "images-in"),
  ], ["wear", "product"], 1);

const COLORS = ["검정", "아이보리", "네이비", "카키"];
const colorShots = COLORS.map((color, index) => {
  const id = `color-${index + 1}`;
  const y = index * 520;
  const built = shot(id, ["source", "swatch"], `첫 번째 참조의 착용 사진에서 옷의 색만 ${color}(으)로 바꾸세요. 나머지 참조의 견본 색감을 따르세요. 모델, 포즈, 배경, 조명은 그대로 두세요. ${PRESERVE}`, y);
  return { nodes: [image(id, "fal:3:4:1.5K", 1, 2, 560, y), ...built.nodes], edges: built.edges };
});
const colorVariants = seed("seed-fashion-colors", "패션 색상 변형 · Seedream 5.5 · 3:4 · 4색",
  `${CREDIT_NOTE} 고른 착용컷을 source 노드에, 색 견본을 swatch 노드에 붙이면 색 프롬프트 4개마다 한 장씩 색만 바꾼 컷을 만들어 저장합니다. Seedream 크레딧 경로는 원본을 편집 입력이 아닌 참조로 받으므로 source 도 참조 노드입니다. 권장 장수: source 1장과 swatch 1~2장, 합계 10장 이하. 쓰지 않을 색은 해당 이미지·프롬프트·저장 노드를 지우세요. 생성 모델은 정확한 색값을 보장하지 않으니 색이 어긋나면 부분 수정이나 리터치 색조정으로 손보세요. CLI·MCP 편집은 kind:source, kind:swatch 로 지정합니다.`, [
    reference("source", "source", "원본", 0, 0),
    reference("swatch", "swatch", "견본", 0, 260),
    ...colorShots.flatMap((entry) => entry.nodes),
  ], colorShots.flatMap((entry) => entry.edges), ["color", "variant"], 4);

const AVOID = "정면·3/4·뒷면·걷는 컷·상반신 컷과 겹치지 않게";
const POSES = [
  ["full-front", "전신 정면, 두 팔은 자연스럽게 내린 포즈", 1],
  ["three-quarter", "전신 3/4 측면, 한 발을 살짝 앞으로 둔 포즈", 1],
  ["back", "전신 뒷모습, 옷의 뒷면 디테일이 보이게(얼굴은 보이지 않아도 됩니다). 의류 참조에 뒷면 사진이 있으면 그 뒷면을 그대로 따르세요", 1],
  ["walking", "걷는 중인 전신 컷, 옷자락의 움직임이 보이게", 1],
  ["upper", "상반신 컷, 옷의 앞면 디테일이 잘 보이게", 1],
  ["pose-still", `앉기, 기대기, 한쪽 다리에 무게 싣기 같은 정적인 화보 포즈 계열에서 매번 새로운 포즈를 골라 ${AVOID}`, 2],
  ["pose-motion", `몸을 돌리는 순간, 옷자락을 잡거나 머리를 넘기는 동작 같은 움직임 계열에서 매번 새로운 포즈를 골라 ${AVOID}`, 2],
  ["pose-gesture", `어깨 너머 돌아보기, 주머니에 손, 카메라 쪽으로 다가오기 같은 시선·손동작 계열에서 매번 새로운 포즈를 골라 ${AVOID}`, 1],
] as const;
const lookbookShots = POSES.map(([id, pose, n], index) => {
  const y = index * 520;
  const built = shot(id, ["model", "tone", "garment"], `첫 번째 참조의 모델이 세 번째 이후 참조의 의류를 입고, 두 번째 참조의 조명과 배경 톤으로 찍은 룩북 사진을 만들어 주세요. ${pose}. 사진 한 장에 한 사람, 한 장면만 담으세요. 화면 분할, 콜라주, 여러 컷 합성은 하지 마세요. 모델의 얼굴과 체형은 유지하세요. ${PRESERVE}`, y);
  // shortcut: 같은 노드의 n장은 같은 프롬프트(같은 해시)라 공급자 표본 차이로만 달라져 포즈가 겹칠 수 있다, 장마다 다른 포즈가 꼭 필요하면 요청 id로 씨앗을 고정한 계획 시점 포즈 뽑기를 엔진에 넣는다.
  return { nodes: [image(id, "fal:3:4:1.5K", n, 3, 560, y), ...built.nodes], edges: built.edges };
});
const lookbook = seed("seed-fashion-lookbook", "패션 룩북 시리즈 · Seedream 5.5 · 3:4 · 10컷",
  `${CREDIT_NOTE} 모델·톤(조명과 배경 견본)·의류 사진으로 고정 5컷(전신 정면, 3/4, 뒷면, 걷는 컷, 상반신)과 포즈컷 5장(정적·움직임·시선과 손동작 계열 3개 노드, 2·2·1장)을 한 번에 만들어 저장합니다. 포즈 프롬프트마다 공통 문단을 복사해 두었으니 공통 문장을 고칠 때는 8개를 함께 고치세요. 뒷면 컷은 garment 에 의류 뒷면 사진이 있어야 정확하고, 없으면 뒷면 무늬나 글자를 지어낼 수 있습니다. 권장 장수: model 1장, tone 1장, garment 1~6장(앞·뒷면 포함), 합계 10장 이하. 같은 사진으로 다시 실행하면 기본 정책('필요한 단계만')이 이전 결과를 다시 쓰므로 새 포즈를 원하면 '전체 재생성'로 실행하세요(다시 과금됩니다). CLI·MCP 편집은 kind:model, kind:tone, kind:garment 로 지정합니다.`, [
    reference("model", "model", "모델", 0, 0),
    reference("tone", "tone", "톤", 0, 260),
    reference("garment", "garment", "의류", 0, 520),
    ...lookbookShots.flatMap((entry) => entry.nodes),
  ], lookbookShots.flatMap((entry) => entry.edges), ["lookbook", "series"], 8);

const detail = seed("seed-fashion-detail", "패션 상세 디테일 · Seedream 5.5 · 1:1 · 2장",
  `${CREDIT_NOTE} 원본 사진을 source 노드에 붙이고 프롬프트에서 확대할 부분을 고치면 1:1 접사 2장을 만들어 저장합니다. 이 컷은 AI가 그린 클로즈업이라 원본에 없는 무늬·글자·부자재가 생길 수 있으므로 원본 대조가 필수입니다. 원본과 다른 컷은 쓰지 마세요. 권장 장수: source 1~2장, 합계 10장 이하. CLI·MCP 편집은 kind:source 로 지정합니다.`, [
    reference("source", "source", "원본", 0, 0),
    text("prompt", `참조 사진에서 소매 끝 단 부분을 확대한 접사 사진을 만들어 주세요. 원본에 있는 질감과 봉제선만 보여 주고 원본에 없는 무늬, 글자, 부자재를 추가하지 마세요. ${PRESERVE}`, 280, 260),
    image("generate", "fal:1:1:1.5K", 2, 1, 560, 0),
    save("save", 1160, 0),
  ], [
    edge("source", "refs", "generate", "img1"),
    edge("prompt", "prompt-out", "generate", "prompt-in"),
    edge("generate", "images-out", "save", "images-in"),
  ], ["detail", "closeup"], 1);

// The styling node carries its photos in its own slots, so no reference node and no img edge: the plan spreads the slots onto the image node.
// Its prompt is derived (the engine refuses a stored prompt that differs from composeStylingPrompt), so the seed writes the composed default.
const styling = stylingOf({});
const stylingWear = seed("seed-fashion-styling", "스타일링 착용컷 · Seedream 5.5 · 3:4 · 4장",
  `${CREDIT_NOTE} 스타일링 노드의 칸(모델, 아우터, 상의, 하의, 원피스, 신발, 가방·소품, 배경·톤)에 사진을 넣으면 모델이 그 옷을 입은 3:4 착용컷 4장을 만들어 저장합니다. 모델 사진은 필수이고 나머지 칸은 선택입니다. CLI·MCP 편집은 kind:styling 의 slots(칸 이름 → 사진 경로)와 styling(옵션 키 → 값)으로 지정하고, 장수·크기는 kind:generator 로 고칩니다. 신발 사진이 없으면 기본 신발을 신깁니다. 사진은 합계 10장 이하, 칸당 6장 이하입니다. 칸마다 옵션이 있으며 시험 표시가 붙은 옵션은 결과가 일정하지 않을 수 있습니다. 결과는 원본 의류와 나란히 놓고 로고·단추·절개선이 같은지 확인한 컷만 쓰세요.`, [
    { id: "styling", type: "textNode", position: { x: 0, y: 0 }, data: { nodeType: "text-input", styling, prompt: composeStylingPrompt(styling, undefined) } },
    image("generate", "fal:3:4:1.5K", 4, 1, 560, 0),
    save("save", 1160, 0),
  ], [
    edge("styling", "prompt-out", "generate", "prompt-in"),
    edge("generate", "images-out", "save", "images-in"),
  ], ["wear", "styling"], 1);

export const fashionSeeds: readonly NodeTemplateRecord[] = [wear, colorVariants, lookbook, detail, stylingWear];
