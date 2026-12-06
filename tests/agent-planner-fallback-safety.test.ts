import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_AGENT_GENERATION_SETTINGS } from "../lib/agentSettings.ts";
import { deriveAgentGenerationPlan, normalizeAgentGenerationPlan } from "../lib/agentGenerationPlanner.ts";
import type { AgentGenerationSettings } from "../lib/agentTypes.ts";

// The regex plan is what runs when the LLM planner is off or fails, so a false
// positive here spends the user's quota on images or a video nobody asked for.
// The automatic maximum is opened to the server's limit: these cases are about what the reader reads from the words, and the
// default maximum of a new conversation (4) would cut every larger count before it could be compared.
const settings: AgentGenerationSettings = { ...DEFAULT_AGENT_GENERATION_SETTINGS, provider: "api", parallelism: 24, maxAutoVariants: 24 };

function plan(prompt: string, overrides: Partial<AgentGenerationSettings> = {}) {
  return deriveAgentGenerationPlan({ prompt, settings: { ...settings, ...overrides } });
}

describe("regex fallback: variant count", () => {
  const singles = [
    "열대 해변 사진",
    "진열장 위의 케이크",
    "열심히 공부하는 학생",
    "그네 장면 그려줘",
    "구두 가지고 노는 강아지",
    "네 개구리 캐릭터 일러스트",
    "3개월 된 강아지",
    "4컷 만화 그려줘",
    "제3장 표지 그림",
    "a ten year old boy at the beach",
    "two cats on a sofa",
    "one red apple",
    // A count that describes the picture: the unit is followed by what the things are doing, not by an order.
    "A4 용지 100장 쌓인 책상",
    "카드 52장이 흩날리는 장면",
    "지폐 20장을 쥔 손",
    "만 원권 10장을 부채처럼 든 손 사진",
    "사진 3장이 걸린 벽",
    "종이 3장으로 만들어진 배",
    "지폐 5장, 동전 3개가 놓인 탁자",
    "네 컷 만화 그려줘",
    "네컷 만화 그려줘",
    "세 가지 색으로 칠한 고양이",
    "두 개의 달이 뜬 밤하늘",
    "다섯 가지 맛 아이스크림 사진",
    "카드 다섯 장을 든 마술사",
    "타로 카드 세 장이 놓인 테이블 사진",
    // Ratios, camera values and product numbers.
    "a 16:9 image of a sunset",
    "세로 9:16 버전",
    "ISO 100 shot of a street at night",
    "85mm f/2.8 shot of a flower",
    "윈도우 11 버전",
    "15 버전 배경",
    "top 10 image",
    "make 4K images",
    "generate 16:9 images",
    "two shots of espresso on a bar",
  ];
  for (const prompt of singles) {
    it(`"${prompt}" stays one image`, () => {
      const result = plan(prompt);
      assert.equal(result.mode, "single");
      assert.equal(result.plannedVariants, 1);
      assert.equal(result.prompts.length, 1);
    });
  }

  const counted: Array<[string, number]> = [
    ["4장 그려줘", 4],
    ["고양이 10장", 10],
    ["고양이 10장 만들어줘", 10],
    ["강아지 사진 3장만 뽑아줘", 3],
    ["로고 6시안 부탁해", 6],
    ["열 장", 10],
    ["고양이 사진 열 장 만들어줘", 10],
    ["열 개 만들어줘", 10],
    ["열한 장 그려줘", 11],
    ["열두 장", 12],
    ["스무 장 만들어줘", 20],
    ["스물네 가지 시안 만들어줘", 24],
    ["풍경 세 장으로 뽑아줘", 3],
    ["포스터 두 장씩", 2],
    ["make three distinct poster variants", 3],
    ["make 12 image variants", 12],
    ["make twenty-four image variants", 24],
    ["5 images of a red fox", 5],
    ["give me four options", 4],
    ["4장을 그려줘", 4],
    ["4장 더 그려줘", 4],
    ["고양이 3장. 배경은 바다", 3],
    // A digit reads the same as the number word.
    ["10개 만들어줘", 10],
    ["네 개 만들어줘", 4],
    ["고양이 사진 4개 만들어줘", 4],
    ["이미지 3개 그려줘", 3],
    ["로고 5개만 뽑아줘", 5],
    ["강아지 그림 2개요", 2],
    ["3가지 스타일로 그려줘", 3],
    ["세 가지 스타일로 그려줘", 3],
    ["make 4 cat images", 4],
    ["make four cat images", 4],
    ["make 5 different logo options", 5],
    // Round guesses take the larger number, and a stated total wins over the per-item count.
    ["두세 장 그려줘", 3],
    ["한두 장만 그려줘", 2],
    ["네다섯 장 뽑아줘", 5],
    ["각각 2장씩 총 4장", 4],
  ];
  for (const [prompt, count] of counted) {
    it(`"${prompt}" plans ${count} images`, () => {
      const result = plan(prompt);
      assert.equal(result.mode, "fanout");
      assert.equal(result.requestedVariants, count);
      assert.equal(result.plannedVariants, count);
      assert.equal(result.prompts.length, count);
    });
  }

  it("keeps the user's automatic maximum on the regex path", () => {
    const result = plan("고양이 10장 만들어줘", { maxAutoVariants: 4 });
    assert.equal(result.requestedVariants, 10);
    assert.equal(result.plannedVariants, 4);
    assert.equal(result.prompts.length, 4);
  });
});

describe("regex fallback: video intent", () => {
  const stills = [
    "영상미 있는 인물 사진",
    "헤어클립을 한 소녀",
    "헤어 클립을 한 소녀",
    "유튜브 영상 썸네일 이미지",
    "유튜브 영상 썸네일 이미지 만들어줘",
    "영상통화 하는 할머니",
    "비디오게임 캐릭터 일러스트",
    "머리카락이 바람에 움직이는 듯한 인물 사진",
    "클립보드를 든 의사",
    // The video is the subject, the look, or what the still is for.
    "비디오 게임 캐릭터 그려줘",
    "영상 통화하는 여자 그려줘",
    "뮤직비디오 스타일로 그려줘",
    "영상 제작 회사 로고 만들어줘",
    "유튜브 영상 제작용 썸네일 이미지 만들어줘",
    "유튜브 영상 만들 때 쓸 썸네일 이미지",
    "영상 말고 사진으로 만들어줘",
    "YouTube video thumbnail image",
    "video game character concept art",
    "Disney animation style portrait",
    "in the style of a Pixar animation",
    "make a thumbnail for my youtube video",
    // A question about the app is not an order for a video.
    "영상도 만들 수 있어?",
    "영상 생성 가능하니?",
  ];
  for (const prompt of stills) {
    it(`"${prompt}" stays an image request`, () => {
      const result = plan(prompt);
      assert.notEqual(result.mode, "video");
      assert.equal(result.plannedVariants, 1);
    });
  }

  const videos = [
    "5초 영상으로 만들어줘",
    "10초 영상 만들어",
    "비디오 만들어줘",
    "동영상 생성해줘",
    "홍보영상 만들어줘",
    "짧은 클립 만들어줘",
    "이 이미지를 애니메이트해줘",
    "이 사진을 움직이게 해줘",
    "방금 그 이미지를 10초 16:9 영상으로 만들어줘",
    "make a video of a cat",
    "animate this image",
    "turn this photo into a video",
    "make a video from this image",
    // A still named after the video word is the source, a look, or unwanted.
    "영상으로 이 사진 바꿔줘",
    "동영상으로 이 사진 바꿔줘",
    "영상을 이 사진으로 만들어줘",
    "영상으로 이 그림 만들어줘",
    "고양이 영상 5초, 사진처럼 사실적으로",
    "영상 한 편, 썸네일은 필요 없어",
    "사진 말고 영상으로",
    "영상은 5초로 만들어줘",
    "영상요",
    "이걸 영상화해줘",
    "5초짜리 클립 하나 만들어줘",
    "짧은 클립으로 부탁해",
    "움직이도록 해줘",
    // 줄 makes the question a polite request.
    "이 사진 영상으로 만들어 줄 수 있어?",
    "영상으로 만들어줄래?",
  ];
  for (const prompt of videos) {
    it(`"${prompt}" plans a video`, () => {
      const result = plan(prompt);
      assert.equal(result.mode, "video");
      assert.equal(result.plannedVariants, 1);
      assert.deepEqual(result.prompts, [prompt]);
    });
  }
});

describe("planner output: automatic maximum", () => {
  const prompts = Array.from({ length: 24 }, (_, index) => `poster ${index + 1}`);
  const llmPlan = { mode: "fanout", prompts, plannedVariants: 24, plannedParallelism: 24, source: "llm-planner" };

  it("cuts a planner fanout down to the user's automatic maximum", () => {
    const result = normalizeAgentGenerationPlan("포스터 여러 장", llmPlan, { ...settings, maxAutoVariants: 4 });
    assert.equal(result.source, "llm-planner");
    assert.equal(result.mode, "fanout");
    assert.deepEqual(result.prompts, prompts.slice(0, 4));
    assert.equal(result.plannedVariants, 4);
    assert.equal(result.requestedVariants, 24);
    assert.ok(result.plannedParallelism <= 4);
  });

  it("turns the plan into a single image when the maximum is one", () => {
    const result = normalizeAgentGenerationPlan("포스터 여러 장", llmPlan, { ...settings, maxAutoVariants: 1 });
    assert.equal(result.mode, "single");
    assert.deepEqual(result.prompts, ["poster 1"]);
    assert.equal(result.plannedVariants, 1);
    assert.equal(result.plannedParallelism, 1);
  });

  it("leaves a planner fanout alone when it fits the maximum", () => {
    const result = normalizeAgentGenerationPlan("포스터 여러 장", llmPlan, { ...settings, maxAutoVariants: 24 });
    assert.equal(result.prompts.length, 24);
    assert.equal(result.plannedVariants, 24);
  });

  it("gives the same plan when a stored capped plan is read back", () => {
    const capped = { ...settings, maxAutoVariants: 4 };
    const first = normalizeAgentGenerationPlan("포스터 여러 장", llmPlan, capped);
    const second = normalizeAgentGenerationPlan("포스터 여러 장", JSON.parse(JSON.stringify(first)), capped);
    assert.deepEqual(second, first);
  });

  // A count the user typed themselves is not an automatic decision.
  for (const source of ["slash-command", "manual-settings"]) {
    it(`does not cut a ${source} plan`, () => {
      const result = normalizeAgentGenerationPlan(
        "poster",
        { ...llmPlan, prompts: prompts.slice(0, 12), plannedVariants: 12, source },
        { ...settings, maxAutoVariants: 4 },
      );
      assert.equal(result.prompts.length, 12);
      assert.equal(result.plannedVariants, 12);
    });
  }

  it("does not touch video plans", () => {
    const result = normalizeAgentGenerationPlan(
      "고양이 영상",
      { mode: "video", prompts: ["cat surfing"], source: "llm-planner", videoParams: { duration: 5 } },
      { ...settings, maxAutoVariants: 1 },
    );
    assert.equal(result.mode, "video");
    assert.deepEqual(result.prompts, ["cat surfing"]);
    assert.equal(result.plannedVariants, 1);
  });
});
