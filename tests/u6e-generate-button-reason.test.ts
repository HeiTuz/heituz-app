import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { build, stop } from "esbuild";
import { buildServerModelCapabilities } from "../lib/modelCapabilities.ts";

/**
 * U6e: the generate button is disabled with a one-line reason when the composed prompt is empty, or when the selected model
 * bills the user's own account and the selected lane's account is certainly disconnected. "unknown" account state and
 * credits-billed models never block, and other reasons (missing elements, refs over the limit) keep their own notices.
 */

const root = fileURLToPath(new URL("../", import.meta.url));

async function renderer() {
  try {
    const result = await build({
      stdin: { resolveDir: root, loader: "tsx", contents: `
        import { createElement } from "react";
        import { renderToStaticMarkup } from "react-dom/server";
        import { GenerateButton } from "./ui/src/components/GenerateButton.tsx";
        import { useAppStore } from "./ui/src/store/useAppStore";
        export function button(locale, state, status) {
          Object.assign(useAppStore.getState(), { locale, ...state });
          globalThis.__status = status;
          globalThis.__uiCaps = status.uiCaps;
          return renderToStaticMarkup(createElement(GenerateButton, { onGenerate() {} }));
        }` },
      bundle: true, write: false, platform: "node", format: "cjs", logLevel: "silent", jsx: "automatic",
      nodePaths: [fileURLToPath(new URL("../ui/node_modules", import.meta.url))],
      define: { "process.env.NODE_ENV": '"production"' },
      plugins: [{ name: "stand-ins", setup(b) {
        const modules: Record<string, string> = {
          "store/useAppStore": `const state = { locale: "ko", activeGenerations: 0, missingElementIds: [], trayItems: [], openReadinessPopup() {}, generate() {}, activeReferenceLimit: () => 12, prompt: "", insertedPrompts: [], provider: "oauth", imageModel: null, imageToolModel: null, videoModelSelected: false, get modelCapabilities() { return globalThis.__uiCaps; } };
            export const useAppStore = Object.assign((select) => select(state), { getState: () => state });`,
          "store/mpwStore": `export const useMpwStore = (select) => select({ phase: "idle" });`,
          "components/GenerationSummary": `export const GenerationSummary = () => null;`,
          "credit-fixture/CreditFixtureGenerateButton": `export const CreditFixtureGenerateButton = () => null;`,
          "components/ClassicHoldNotice": `export const ClassicHoldNotice = () => null;`,
          "form/useCostLine": `export const useCostLine = () => ({ kind: "unknown" });`,
          "composer/TemplateOnlyNotice": `export const TemplateOnlyNotice = () => null; export const useTemplateOnlyReasons = () => [];`,
          "form/LaneCooldownNotice": `export const LaneCooldownNotice = () => null; export const useLaneCooldown = () => 0;`,
          "form/AccountCountEstimate": `export const AccountCountEstimate = () => null;`,
          "hooks/useOAuthStatus": `export const useOAuthStatus = () => globalThis.__status.oauth; export const OAUTH_CHANGED_EVENT = 'oauth-changed';`,
          "hooks/useGrokStatus": `export const useGrokStatus = () => globalThis.__status.grok;`,
          // The generate slot's own account step (composer/GenerateEntrySlot) and the cost line are not what this test reads; the status they read is the test's `image` state.
          "form/CostLine": `export const CostLine = () => null;`,
          "hooks/useAccountStatus": `export const useAccountStatus = () => ({ status: { image: { state: globalThis.__status.image ?? "connected" } } });`,
          "composer/GenerateEntrySlot": `export const GenerateEntrySlot = () => null; export const GenerateEntryReason = () => null;`,
        };
        b.onResolve({ filter: /(store\/useAppStore|store\/mpwStore|GenerationSummary|CreditFixtureGenerateButton|ClassicHoldNotice|form\/useCostLine|composer\/TemplateOnlyNotice|form\/LaneCooldownNotice|form\/AccountCountEstimate|hooks\/useOAuthStatus|hooks\/useGrokStatus|form\/CostLine|hooks\/useAccountStatus|composer\/GenerateEntrySlot)$/ }, (args) => {
          const key = Object.keys(modules).find((name) => args.path.endsWith(name.split("/").pop()!));
          return key ? { path: key, namespace: "stand-in" } : undefined;
        });
        b.onLoad({ filter: /.*/, namespace: "stand-in" }, (args) => ({ loader: "js", contents: modules[args.path]! }));
      } }],
    });
    const dir = mkdtempSync(join(tmpdir(), "imggen2-generate-reason-"));
    try {
      const file = join(dir, "button.cjs");
      writeFileSync(file, result.outputFiles[0]!.text);
      return createRequire(import.meta.url)(file) as {
        button(locale: string, state: Record<string, unknown>, status: { oauth: unknown; grok: unknown; uiCaps?: unknown }): string;
      };
    } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
  } finally { await stop(); }
}

const generateButton = (html: string): string => html.match(/<button[^>]*generate-btn[^>]*>/)?.[0] ?? "";
const statusUnknown = { oauth: null, grok: null };

test("an empty prompt keeps the button off with a reason line naming the prompt", async () => {
  const { button } = await renderer();
  const empty = button("ko", { prompt: "", insertedPrompts: [] }, statusUnknown);
  assert.match(generateButton(empty), /disabled/);
  assert.match(empty, /<p role="status" id="generate-reason" class="generate-row__reason">프롬프트를 입력하세요\.<\/p>/);
  assert.match(generateButton(empty), /aria-describedby="generate-reason"/);
  assert.match(generateButton(empty), /title="프롬프트를 입력하세요\."/);
  const filled = button("ko", { prompt: "a harbour at dusk", insertedPrompts: [] }, statusUnknown);
  assert.doesNotMatch(generateButton(filled), /disabled/);
  assert.doesNotMatch(filled, /id="generate-reason"/);
});

test("a subscription model on a disconnected lane is held with the connect-first reason; unknown never blocks", async () => {
  const { button } = await renderer();
  const uiCaps = buildServerModelCapabilities(12).capabilities;
  const disconnected = button("ko", { prompt: "a harbour at dusk", provider: "oauth", imageModel: "gpt-6-luna" },
    { oauth: { status: "auth_required" }, grok: { status: "offline" }, uiCaps });
  assert.match(generateButton(disconnected), /disabled/);
  assert.match(disconnected, /<p role="status" id="generate-reason" class="generate-row__reason">먼저 계정을 연결하세요<\/p>/);
  assert.match(generateButton(disconnected), /aria-describedby="generate-reason"/);
  assert.match(generateButton(disconnected), /title="먼저 계정을 연결하세요"/);
  const unknown = button("ko", { prompt: "a harbour at dusk", provider: "oauth", imageModel: "gpt-6-luna" }, statusUnknown);
  assert.doesNotMatch(generateButton(unknown), /disabled/);
  assert.doesNotMatch(unknown, /id="generate-reason"/);
});

test("a credits-billed model is never held by the account condition", async () => {
  const { button } = await renderer();
  const credits = button("ko", { prompt: "a harbour at dusk", provider: "kie", imageModel: "gpt-image-2-text-to-image" },
    { oauth: { status: "auth_required" }, grok: { status: "offline" } });
  assert.doesNotMatch(generateButton(credits), /disabled/);
  assert.doesNotMatch(credits, /id="generate-reason"/);
});
