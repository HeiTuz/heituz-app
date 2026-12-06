import assert from "node:assert/strict";
import { test } from "node:test";
import { loadUiModule } from "./_renderUi.ts";

/**
 * U4e, option (a): a classic job of several images on an account lane sends its first render alone and the rest only after it ended
 * (lib/laneCooldown.ts createLaneGate). The count picker and the count confirmation say so, and only where it happens.
 */

interface Module {
  firstAlone(state: Record<string, unknown>): boolean;
  picker(state: Record<string, unknown>): string;
}

const load = () => loadUiModule<Module>(`
  import { createElement } from "react";
  import { renderToStaticMarkup } from "react-dom/server";
  import { useAppStore } from "./ui/src/store/useAppStore";
  import { firstRenderGoesAlone } from "./ui/src/lib/accountCountConsent.ts";
  import { CountPicker } from "./ui/src/components/CountPicker.tsx";
  export const firstAlone = (state) => firstRenderGoesAlone(state);
  export const picker = (state) => { Object.assign(useAppStore.getState(), { locale: "ko", uiMode: "classic", ...state }); return renderToStaticMarkup(createElement(CountPicker)); };`);

const base = { provider: "oauth", multimode: false, imageLaneControls: { batchN: false }, count: 4, videoModelSelected: null };

test("the first image goes alone only for several images on an account lane, sent one request each", async () => {
  const m = await load();
  assert.equal(m.firstAlone(base), true);
  assert.equal(m.firstAlone({ ...base, provider: "grok" }), true);
  assert.equal(m.firstAlone({ ...base, count: 1 }), false, "one image waits for nothing");
  assert.equal(m.firstAlone({ ...base, imageLaneControls: { batchN: true } }), false, "one request for all images");
  assert.equal(m.firstAlone({ ...base, multimode: true }), false, "multimode stages");
  assert.equal(m.firstAlone({ ...base, provider: "kie" }), false, "a lane the server does not gate");
});

test("the count picker says so under the count, next to the high-count hint", async () => {
  const m = await load();
  assert.match(m.picker({ ...base, count: 3 }), /첫 장을 먼저 보내 계정 한도를 확인한 뒤 나머지를 함께 보냅니다/);
  assert.doesNotMatch(m.picker({ ...base, count: 1 }), /첫 장을 먼저/);
  const six = m.picker({ ...base, count: 6 });
  assert.match(six, /시간이 더 걸릴 수 있습니다/);
  assert.match(six, /첫 장을 먼저/);
});
