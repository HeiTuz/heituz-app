import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { build, stop } from "esbuild";
import { uiStandIn } from "./_uiStandIn.mjs";

/**
 * What the classic screens show for a request whose outcome is in doubt (P4c): "결과 확인 필요", "다시 확인" (reads only)
 * and "새로 생성" - never a retry. The component is rendered to markup against a small stand-in for the app store (the
 * store's own behaviour is tests/classic-hold-ui.test.mjs).
 */

const root = fileURLToPath(new URL("../", import.meta.url));

interface Hold {
  runId: string; requestId: string; attemptId: string; state: string; stage: string | null; reconcilable: boolean; reasonCode: string | null; reason: string | null;
  surface: string; intentKey: string; sessionId: string | null; prompt: string | null; provider: string; model: string; createdAt: number; checking?: boolean;
}
const hold = (over: Partial<Hold> = {}): Hold => ({ runId: "run_1", requestId: "req-1", attemptId: "att_1", state: "unknown", stage: "settled", reconcilable: true, reasonCode: "NETWORK_FAILED",
  reason: null, surface: "generate", intentKey: "gi-aaaa", sessionId: null, prompt: "a harbour at dawn", provider: "oauth", model: "gpt-6-luna", createdAt: 1, ...over });

async function renderer(): Promise<(state: { locale: string; classicHolds: Hold[] }) => string> {
  try {
    const result = await build({
      stdin: { resolveDir: root, loader: "tsx", contents: `
        import { createElement } from "react";
        import { renderToStaticMarkup } from "react-dom/server";
        import { ClassicHoldNotice } from "./ui/src/components/ClassicHoldNotice.tsx";
        import { useAppStore } from "./ui/src/store/useAppStore";
        export function render(state) { Object.assign(useAppStore.getState(), state); return renderToStaticMarkup(createElement(ClassicHoldNotice)); }` },
      bundle: true, write: false, platform: "node", format: "cjs", logLevel: "silent", jsx: "automatic",
      nodePaths: [fileURLToPath(new URL("../ui/node_modules", import.meta.url))],
      define: { "process.env.NODE_ENV": '"production"' },
      plugins: [uiStandIn(), { name: "store-stand-in", setup(b) {
        b.onResolve({ filter: /store\/useAppStore$/ }, () => ({ path: "stand-in", namespace: "stand-in" }));
        b.onLoad({ filter: /.*/, namespace: "stand-in" }, () => ({ loader: "js", contents: `
          const state = { classicHolds: [], graphNodes: [], provider: "oauth", locale: "ko", reconcileClassicHold() {}, generateClassicAnew() {}, reconcileNodeHold() {}, generateNodeAnew() {} };
          export const useAppStore = Object.assign((select) => select(state), { getState: () => state });` }));
      } }],
    });
    const dir = mkdtempSync(join(tmpdir(), "imggen2-notice-"));
    try {
      const file = join(dir, "notice.cjs");
      writeFileSync(file, result.outputFiles[0]!.text);
      const module = createRequire(import.meta.url)(file) as { render(state: unknown): string };
      return (state) => module.render(state);
    } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
  } finally { await stop(); }
}

test("the notice shows 결과 확인 필요, 다시 확인 and 새로 생성, the request's prompt, and no retry", async () => {
  const render = await renderer();
  const html = render({ locale: "ko", classicHolds: [hold()] });
  assert.match(html, /결과 확인 필요/);
  assert.match(html, /다시 확인/);
  assert.match(html, /새로 생성/);
  assert.match(html, /a harbour at dawn/);
  assert.doesNotMatch(html, /재시도|다시 시도|retry/i);
  assert.equal((html.match(/<button/g) ?? []).length, 3, "the two verbs and removing it from the list");
  assert.equal((html.match(/hold-row__dismiss/g) ?? []).length, 1);
  assert.equal(render({ locale: "ko", classicHolds: [] }), "", "nothing to check, nothing shown");
});

test("a look in progress is 결과 확인 중 and cannot be pressed twice; 다시 확인 is off when the server has nothing to look at", async () => {
  const render = await renderer();
  const html = render({ locale: "ko", classicHolds: [hold({ reconcilable: false }), hold({ attemptId: "att_2", checking: true })] });
  assert.match(html, /결과 확인 중/);
  const buttons = html.match(/<button[^>]*>/g) ?? [];
  assert.equal(buttons.length, 5, "the unreconcilable one has no 다시 확인 to press; the one being checked keeps all three, off");
  assert.equal(buttons.filter((button) => /disabled/.test(button)).length, 3, "the one being checked can do nothing until the look ends");
});

test("the same notice speaks every language of the app", async () => {
  const render = await renderer();
  const want: Record<string, RegExp[]> = { en: [/Check again/, /Generate anew/], "zh-Hans": [/重新确认/, /重新生成/], "zh-Hant": [/重新確認/, /重新生成/] };
  for (const [locale, patterns] of Object.entries(want)) {
    const html = render({ locale, classicHolds: [hold()] });
    for (const pattern of patterns) assert.match(html, pattern, locale);
    assert.doesNotMatch(html, /classicHold\./, `${locale}: no missing key`);
  }
});
