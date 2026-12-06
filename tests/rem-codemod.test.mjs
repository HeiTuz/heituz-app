import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { transform } from "../scripts/ui/rem-codemod.mjs";

const run = (css) => transform(css, "sample.css");

describe("rem-codemod", () => {
  it("토큰과 값이 같은 간격·터치·글자 크기만 토큰으로 바꾼다", () => {
    const { css, changes } = run(".a { padding: 8px 12px; gap: 16px; min-height: 44px; font-size: 14px; width: calc((100% - 44px) / 2); }");
    assert.equal(css, ".a { padding: var(--sp-2) var(--sp-3); gap: var(--sp-4); min-height: var(--touch-min); font-size: var(--fs-body-lg); width: calc((100% - var(--touch-min)) / 2); }");
    assert.deepEqual(changes, { spacing: 3, touch: 2, font: 1 });
  });

  it("격자 밖 간격, 음수, 테두리, 반지름, 미디어 머리말, 사용자 변수는 건드리지 않는다", () => {
    const sample = ".b { padding: 6px 10px; margin: -8px; border: 1px solid red; border-radius: 8px; --x: 8px; top: 44px; letter-spacing: 0.02em; }\n@media (max-width: 680px) { .b { color: red; } }";
    assert.equal(run(sample).css, sample);
  });

  it("같은 줄에 px-keep 주석이 붙은 선언은 건너뛴다", () => {
    const sample = ".c { height: 44px; /* px-keep: libraryGridMetrics */\n  padding: 8px; }";
    assert.equal(run(sample).css, ".c { height: 44px; /* px-keep: libraryGridMetrics */\n  padding: var(--sp-2); }");
  });

  it("컨트롤 높이와 위치 속성의 44px 는 바꾸지 않고 후보로만 낸다", () => {
    const { css, hand } = run(".d { height: 36px; } .e { top: 44px; } .f { width: 32px; height: 32px; }");
    assert.equal(css, ".d { height: 36px; } .e { top: 44px; } .f { width: 32px; height: 32px; }");
    assert.deepEqual(hand.map((h) => h.kind), ["control-height", "position-44", "square-icon", "control-height"]);
  });

  it("함수 안의 간격 값과 !important 를 보존한다", () => {
    assert.equal(run(".g { padding: calc(8px + 2px) !important; margin: 8px !important; }").css, ".g { padding: calc(8px + 2px) !important; margin: var(--sp-2) !important; }");
  });
});
