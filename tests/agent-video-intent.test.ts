import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseVideoParams } from "../lib/agentGenerationPlanner.js";
import { isVideoIntent } from "../lib/agentVideoIntent.js";

describe("Agent video intent detection", () => {
  describe("true positives — should trigger video", () => {
    const cases = [
      "make a video of a cat",
      "비디오 만들어줘",
      "동영상 생성해줘",
      "animate this image",
      "이 이미지를 애니메이트해줘",
      "10초 영상 만들어",
      "짧은 클립 만들어줘",
    ];
    for (const c of cases) {
      it(`"${c}" → video`, () => assert.ok(isVideoIntent(c)));
    }
  });

  describe("true negatives — should NOT trigger video", () => {
    const cases = [
      "a beautiful landscape photo",
      "video game character poster",
      "make a thumbnail for my youtube video",
      "film noir style portrait",
      "movie poster design",
      "draw a cat playing piano",
      "사진 찍어줘",
      "이미지 생성해줘",
      "영상미 있는 인물 사진",
      "헤어클립을 한 소녀",
      "유튜브 영상 썸네일 이미지",
    ];
    for (const c of cases) {
      it(`"${c}" → NOT video`, () => assert.ok(!isVideoIntent(c)));
    }
  });
});

describe("parseVideoParams", () => {
  it("extracts duration in seconds", () => {
    assert.deepEqual(parseVideoParams("10초 비디오"), { duration: 10 });
  });
  it("extracts duration with 's' suffix", () => {
    assert.deepEqual(parseVideoParams("make a 5s video"), { duration: 5 });
  });
  it("extracts resolution", () => {
    assert.deepEqual(parseVideoParams("720p video"), { resolution: "720p" });
  });
  it("extracts 1080p resolution", () => {
    assert.deepEqual(parseVideoParams("1080p image-to-video"), { resolution: "1080p" });
  });
  it("extracts aspect ratio", () => {
    assert.deepEqual(parseVideoParams("16:9 video"), { aspectRatio: "16:9" });
  });
  it("extracts all params together", () => {
    const r = parseVideoParams("10초 720p 16:9 비디오 만들어줘");
    assert.equal(r.duration, 10);
    assert.equal(r.resolution, "720p");
    assert.equal(r.aspectRatio, "16:9");
  });
  it("returns empty for no params", () => {
    assert.deepEqual(parseVideoParams("make a video of a cat"), {});
  });
  it("clamps duration to valid range", () => {
    assert.deepEqual(parseVideoParams("99초 비디오"), {});
  });
});
