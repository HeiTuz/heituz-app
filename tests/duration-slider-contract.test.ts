// 모델이 선언한 영상 길이 목록과 자동 값의 native Select 회귀 계약.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

const root = process.cwd();
const readSource = (path) => readFileSync(join(root, path), "utf8");

describe("dynamic duration slider contract", () => {
  it("정확한 허용 길이를 native Select에 전달하고 자동 값을 분리한다", () => {
    const selector = readSource("ui/src/components/controls/DurationSlider.tsx");
    assert.match(selector, /<Select/);
    assert.match(selector, /values\.map\(seconds/);
    assert.match(selector, /next === "auto" \? null : Number\(next\)/);
    assert.doesNotMatch(selector, /type="range"/);
  });

  it("renders the core video length through the same slider", () => {
    const panel = readSource("ui/src/components/VideoControlsPanel.tsx");
    assert.match(panel, /<DurationSlider/);
    assert.match(panel, /values=\{DURATIONS\.filter\(\(d\) => d <= maxDuration\)\}/);
    assert.doesNotMatch(panel, /DURATIONS\.filter\(\(d\) => d <= maxDuration\)\.map/);
  });

  it("빈 capability는 길이 컨트롤을 표시하지 않는다", () => {
    const selector = readSource("ui/src/components/controls/DurationSlider.tsx");
    assert.match(selector, /if \(!values\.length\) return null/);
    assert.match(selector, /disabled=\{disabled\}/);
  });
});
