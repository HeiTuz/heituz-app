import type { NodeTemplateRecord } from "./nodeTemplateStore.js";
import { CHARACTER_SHEET_DEFAULTS } from "../shared/workflow/characterSheet.js";
import { composeCharacterSheetPrompt } from "../shared/workflow/characterSheetPrompt.js";
import { fashionSeeds } from "./nodeTemplateSeedsFashion.js";

type Node = NodeTemplateRecord["graph"]["nodes"][number];
type Edge = NodeTemplateRecord["graph"]["edges"][number];

function save(id: string, x: number, y: number): Node {
  return { id, type: "imageSaveNode", position: { x, y }, data: { nodeType: "image-save" } };
}

function link(id: string, source: string, sourceHandle: string, target: string, targetHandle: string): Edge {
  return { id, source, target, sourceHandle, targetHandle };
}

function seed(
  id: string,
  name: string,
  description: string,
  nodes: Node[],
  edges: Edge[],
  tags: string[],
  expectedTerminalResults: number,
  requiredPlaceholders: string[] = [],
): NodeTemplateRecord {
  return {
    id,
    name,
    description,
    source: "seed",
    graph: { nodes, edges, viewport: { x: 0, y: 0, zoom: 1 }, manifest: { requiredPlaceholders, expectedTerminalResults } },
    tags,
    version: 1,
    createdAt: 0,
    updatedAt: 0,
  };
}

const characterSheetSubscription = seed("seed-character-sheet-subscription", "캐릭터 시트 (구독)", "얼굴과 의상 참조로 한 장의 캐릭터 시트를 만듭니다.", [
    { id: "face", type: "elementReferenceNode", position: { x: 0, y: 0 }, data: { nodeType: "element-reference", characterSheetReference: "face", elementId: null, missing: true, refCount: 0 } },
    { id: "outfit", type: "elementReferenceNode", position: { x: 0, y: 350 }, data: { nodeType: "element-reference", characterSheetReference: "outfit", elementId: null, missing: true, refCount: 0 } },
    { id: "form", type: "textNode", position: { x: 320, y: 0 }, data: { nodeType: "text-input", characterSheet: CHARACTER_SHEET_DEFAULTS, prompt: composeCharacterSheetPrompt(CHARACTER_SHEET_DEFAULTS) } },
    { id: "generate", type: "imageNode", position: { x: 680, y: 0 }, data: { provider: "oauth", model: "gpt-6.2-sol", size: "1824x1024", inputCount: 2, prompt: "" } },
    { id: "save", type: "imageSaveNode", position: { x: 1160, y: 0 }, data: { nodeType: "image-save" } },
  ], [
    { id: "face-generate", source: "face", target: "generate", sourceHandle: "refs", targetHandle: "img1" },
    { id: "form-generate", source: "form", target: "generate", sourceHandle: "prompt-out", targetHandle: "prompt-in" },
    { id: "generate-save", source: "generate", target: "save", sourceHandle: "images-out", targetHandle: "images-in" },
  ], ["character", "sheet", "subscription"], 1);

/**
 * A character photo on the reference node (img1) and a prompt make one Grok 2.0 batch that is saved. threads-daily plans
 * this template by id and its contract reads `data.kind` on the planned session, so these two nodes keep `kind`.
 */
const referenceGrokBatch = seed("seed-reference-grok-batch", "참조 사진 · Grok 2.0 · 3:4 2K · 8장 저장",
  "이미지 노드(img1)에 캐릭터 정면 사진을 붙이고 프롬프트로 Grok 2.0 3:4 2K 이미지 8장을 만들어 저장합니다. Threads 자동화가 쓰는 구성입니다.", [
    { id: "reference", type: "elementReferenceNode", position: { x: 0, y: 0 }, data: { kind: "reference", nodeType: "element-reference", elementId: null, missing: true, refCount: 0 } },
    { id: "prompt", type: "textNode", position: { x: 0, y: 260 }, data: { nodeType: "text-input", prompt: "참조 이미지의 인물을 유지한 사진을 만들어 주세요. 얼굴과 머리 모양은 유지하고 카메라 구도와 자연광을 조금씩 달리한 변형을 원합니다. 문자와 로고는 넣지 마세요." } },
    { id: "generate", type: "imageNode", position: { x: 400, y: 0 }, data: {
      kind: "generator", provider: "grok", model: "grok-imagine-image-2.0", size: "grok:3:4:2k", reasoningEffort: "none", n: 8, inputCount: 1, prompt: "",
      workflowDraft: { version: 1, presetIds: [], insertedPrompts: [], requestOptions: { quality: "medium", size: "grok:3:4:2k", format: "png", webSearchEnabled: false }, promptMode: "direct" },
    } },
    save("save", 760, 0),
  ], [
    link("reference-generate", "reference", "refs", "generate", "img1"),
    link("prompt-generate", "prompt", "prompt-out", "generate", "prompt-in"),
    link("generate-save", "generate", "images-out", "save", "images-in"),
  ], ["threads", "grok", "reference", "batch"], 1);

const referenceGptBatch = seed("seed-reference-gpt-batch", "참조 사진 · GPT · 3:4 · 8장 저장",
  "이미지 노드(img1)에 캐릭터 정면 사진을 붙이고 프롬프트로 ChatGPT 구독 계정(과금 없음)에서 3:4 이미지 8장을 만들어 저장합니다.", [
    { id: "reference", type: "elementReferenceNode", position: { x: 0, y: 0 }, data: { kind: "reference", nodeType: "element-reference", elementId: null, missing: true, refCount: 0 } },
    { id: "prompt", type: "textNode", position: { x: 0, y: 260 }, data: { nodeType: "text-input", prompt: "참조 이미지의 인물을 유지한 사진을 만들어 주세요. 얼굴과 머리 모양은 유지하고 카메라 구도와 자연광을 조금씩 달리한 변형을 원합니다. 문자와 로고는 넣지 마세요." } },
    { id: "generate", type: "imageNode", position: { x: 400, y: 0 }, data: {
      kind: "generator", provider: "oauth", model: "gpt-6.2-sol", size: "1152x1536", n: 8, inputCount: 1, prompt: "",
      workflowDraft: { version: 1, presetIds: [], insertedPrompts: [], requestOptions: { quality: "medium", size: "1152x1536", format: "png" }, promptMode: "direct" },
    } },
    save("save", 760, 0),
  ], [
    link("reference-generate", "reference", "refs", "generate", "img1"),
    link("prompt-generate", "prompt", "prompt-out", "generate", "prompt-in"),
    link("generate-save", "generate", "images-out", "save", "images-in"),
  ], ["threads", "gpt", "reference", "batch"], 1);

const referenceSeedreamBatch = seed("seed-reference-seedream-batch", "참조 사진 · Seedream 5.5 · 3:4 1.5K · 8장 저장",
  "크레딧 레인: spendCap 승인 필요. 이미지 노드(img1)에 캐릭터 정면 사진을 붙이고 fal Seedream 5.5로 3:4 1.5K 이미지 8장을 만들어 저장합니다.", [
    { id: "reference", type: "elementReferenceNode", position: { x: 0, y: 0 }, data: { kind: "reference", nodeType: "element-reference", elementId: null, missing: true, refCount: 0 } },
    { id: "prompt", type: "textNode", position: { x: 0, y: 260 }, data: { nodeType: "text-input", prompt: "참조 이미지의 인물을 유지한 사진을 만들어 주세요. 얼굴과 머리 모양은 유지하고 카메라 구도와 자연광을 조금씩 달리한 변형을 원합니다. 문자와 로고는 넣지 마세요." } },
    { id: "generate", type: "imageNode", position: { x: 400, y: 0 }, data: {
      kind: "generator", provider: "fal", model: "seedream-5-5", size: "fal:3:4:1.5K", n: 8, inputCount: 1, prompt: "",
      workflowDraft: { version: 1, presetIds: [], insertedPrompts: [], requestOptions: { quality: "medium", size: "fal:3:4:1.5K", format: "png" }, promptMode: "direct" },
    } },
    save("save", 760, 0),
  ], [
    link("reference-generate", "reference", "refs", "generate", "img1"),
    link("prompt-generate", "prompt", "prompt-out", "generate", "prompt-in"),
    link("generate-save", "generate", "images-out", "save", "images-in"),
  ], ["threads", "seedream", "fal", "credits", "reference", "batch"], 1);

const PROVIDERS = [
  { id: "gpt", provider: "oauth", model: "gpt-6.2-sol" },
  { id: "gemini", provider: "agy", model: "nano-banana-2" },
  { id: "grok", provider: "grok", model: "grok-imagine-image-2.0" },
] as const;

const providerCompare = seed("seed-provider-compare", "프로바이더 비교", "같은 프롬프트를 GPT, Gemini, Grok 구독 계정에서 한 장씩 만들어 각각 저장합니다.", [
    { id: "prompt", type: "textNode", position: { x: 0, y: 240 }, data: { nodeType: "text-input", prompt: "" } },
    ...PROVIDERS.flatMap(({ id, provider, model }, index) => [
      { id, type: "imageNode", position: { x: 400, y: index * 240 }, data: { provider, model, inputCount: 1, prompt: "" } },
      save(`${id}-save`, 760, index * 240),
    ]),
  ], PROVIDERS.flatMap(({ id }) => [
    link(`prompt-${id}`, "prompt", "prompt-out", id, "prompt-in"),
    link(`${id}-save`, id, "images-out", `${id}-save`, "images-in"),
  ]), ["compare", "providers", "gpt", "gemini", "grok"], 3);

const referenceEditVideo = seed("seed-reference-edit-i2v", "참조→편집→I2V", "참조 이미지를 편집해 저장하고, 편집한 이미지로 영상을 만듭니다.", [
    { id: "reference", type: "elementReferenceNode", position: { x: 0, y: 0 }, data: { nodeType: "element-reference", elementId: null, missing: true, refCount: 0 } },
    { id: "edit-prompt", type: "textNode", position: { x: 0, y: 260 }, data: { nodeType: "text-input", prompt: "" } },
    { id: "edit", type: "imageNode", position: { x: 400, y: 0 }, data: { provider: "oauth", model: "gpt-6.2-sol", inputCount: 1, prompt: "" } },
    save("edit-save", 760, 0),
    { id: "video", type: "videoNode", position: { x: 760, y: 260 }, data: { nodeType: "video-generate", prompt: "" } },
  ], [
    link("reference-edit", "reference", "refs", "edit", "img1"),
    link("prompt-edit", "edit-prompt", "prompt-out", "edit", "prompt-in"),
    link("edit-save", "edit", "images-out", "edit-save", "images-in"),
    link("edit-video", "edit", "image-out", "video", "img1"),
  ], ["edit", "i2v", "reference"], 2);

export const nodeTemplateSeeds: readonly NodeTemplateRecord[] = [
  referenceGrokBatch,
  providerCompare,
  referenceEditVideo,
  characterSheetSubscription,
  referenceGptBatch,
  referenceSeedreamBatch,
  ...fashionSeeds,
];

export const NODE_TEMPLATE_SEEDS = nodeTemplateSeeds;
