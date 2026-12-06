import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { build, stop } from "esbuild";
import { buildServerModelCapabilities } from "../lib/modelCapabilities.ts";
import type { ModelCapability } from "../shared/capability/schema.ts";
import { selectModelCapability } from "../shared/capability/select.ts";
import { effectiveReferenceLimit, GROK_VIDEO_REF_LIMIT } from "../ui/src/lib/referenceLimits.ts";
import { withJobTrackingUi } from "./_jobTrackingUiFixture.ts";

/**
 * The reference tray's limit follows the selected model's capability (P5b S3). The lane-level figure still applies, the
 * capability can only tighten it, a model the list does not know keeps the lane figure, and more references than the limit means
 * an alert in the tray and a generate button that cannot be pressed.
 */

const root = fileURLToPath(new URL("../", import.meta.url));
const list = buildServerModelCapabilities(20).capabilities;
const find = (lane: string, model: string, renderer?: string | null): ModelCapability => {
  const found = selectModelCapability(list, { lane, model, ...(renderer === undefined ? {} : { renderer }) });
  assert.ok(found, `${lane}/${model}`);
  return found;
};
const luna = find("oauth", "gpt-6-luna");
const kie = find("kie", "gpt-image-2-text-to-image");
const agy = find("agy", "nano-banana-2");

test("the Codex OAuth model stops at 16 however high the configured cap is; no capability, no change", () => {
  const input = { provider: "oauth" as const, serverLimit: 20, videoModelSelected: false };
  assert.equal(effectiveReferenceLimit(input), 20, "without a capability the lane figure stands");
  assert.equal(effectiveReferenceLimit({ ...input, capability: luna }), 16);
  assert.equal(effectiveReferenceLimit({ ...input, capability: undefined }), 20);
});

test("a capability only tightens: it never lifts the configured cap or the lane's own figure", () => {
  assert.equal(effectiveReferenceLimit({ provider: "oauth", serverLimit: 3, videoModelSelected: false, capability: luna }), 3);
  assert.equal(effectiveReferenceLimit({ provider: "agy", serverLimit: 2, videoModelSelected: false, capability: agy }), 2);
  assert.equal(effectiveReferenceLimit({ provider: "agy", serverLimit: 12, videoModelSelected: false, capability: agy }), 3);
  // A model that takes no reference at all (text-to-image) is a limit of zero, not the lane's.
  assert.equal(effectiveReferenceLimit({ provider: "kie", serverLimit: 12, videoModelSelected: false, capability: kie }), 0);
});

test("a video selection keeps its own limit whatever capability is passed", () => {
  assert.equal(effectiveReferenceLimit({ provider: "grok", serverLimit: 99, videoModelSelected: true, capability: kie }), GROK_VIDEO_REF_LIMIT);
});

test("the store reads the list once at start and the tray limit follows the selected model; a list that cannot be read changes nothing", async () => {
  await withJobTrackingUi(async (f) => {
    const store = f.runtime.useAppStore;
    // First the list cannot be read (a server that predates it): the lane-level figure is all there is.
    f.route("GET", "/api/capabilities", () => Response.json({ limits: { maxRefCount: 20 } }));
    f.route("GET", "/api/capabilities/models", () => new Response("{}", { status: 500 }));
    store.setState({ provider: "oauth", imageModel: "gpt-6-luna" });
    await store.getState().syncCapabilities();
    assert.equal(store.getState().modelCapabilities, null);
    assert.equal(store.getState().activeReferenceLimit(), 20);
    // Then it is readable.
    f.route("GET", "/api/capabilities/models", () => Response.json(buildServerModelCapabilitiesBody()));
    await store.getState().syncCapabilities();
    for (let i = 0; i < 20 && store.getState().modelCapabilities === null; i++) await setImmediate();
    assert.equal(store.getState().modelCapabilities?.length, list.length);
    assert.equal(store.getState().activeReferenceLimit(), 16, "Codex OAuth luna");
    store.setState({ provider: "kie", imageModel: "gpt-image-2-text-to-image" });
    assert.equal(store.getState().activeReferenceLimit(), 0, "text-to-image takes none");
  });
});

function buildServerModelCapabilitiesBody() {
  return buildServerModelCapabilities(20);
}

type TrayItem = { tokenId: string; kind: "attachment"; tag: string; source: { dataUrl: string } };
const item = (n: number): TrayItem => ({ tokenId: `t${n}`, kind: "attachment", tag: `ref${n}`, source: { dataUrl: "data:image/png;base64,AA==" } });

async function renderer() {
  try {
    const result = await build({
      stdin: { resolveDir: root, loader: "tsx", contents: `
        import { createElement } from "react";
        import { renderToStaticMarkup } from "react-dom/server";
        import { ReferenceTray } from "./ui/src/components/composer/ReferenceTray.tsx";
        import { GenerateButton } from "./ui/src/components/GenerateButton.tsx";
        import { useAppStore } from "./ui/src/store/useAppStore";
        export function tray(locale, items, limit) {
          Object.assign(useAppStore.getState(), { locale });
          return renderToStaticMarkup(createElement(ReferenceTray, { items, limit, onRemove() {}, onAdd() {} }));
        }
        export function button(locale, count, limit, extra) {
          Object.assign(useAppStore.getState(), { locale, trayItems: Array.from({ length: count }, (_, i) => ({ tokenId: "t" + i })), activeReferenceLimit: () => limit }, extra ?? {});
          return renderToStaticMarkup(createElement(GenerateButton, { onGenerate() {} }));
        }` },
      bundle: true, write: false, platform: "node", format: "cjs", logLevel: "silent", jsx: "automatic",
      nodePaths: [fileURLToPath(new URL("../ui/node_modules", import.meta.url))],
      define: { "process.env.NODE_ENV": '"production"' },
      plugins: [{ name: "stand-ins", setup(b) {
        const modules: Record<string, string> = {
          "store/useAppStore": `const state = { locale: "ko", activeGenerations: 0, missingElementIds: [], trayItems: [], openReadinessPopup() {}, generate() {}, prompt: "a harbour at dusk", insertedPrompts: [], provider: "oauth" };
            export const useAppStore = Object.assign((select) => select(state), { getState: () => state });`,
          "store/mpwStore": `export const useMpwStore = (select) => select({ phase: "idle" });`,
          "components/GenerationSummary": `export const GenerationSummary = () => null;`,
          "credit-fixture/CreditFixtureGenerateButton": `export const CreditFixtureGenerateButton = () => null;`,
          "components/ClassicHoldNotice": `export const ClassicHoldNotice = () => null;`,
          // The cost line and the lane-only notice read the lane catalog and the whole form; this test is about the tray's limit.
          "form/useCostLine": `export const useCostLine = () => ({ kind: "unknown" });`,
          "composer/TemplateOnlyNotice": `export const TemplateOnlyNotice = () => null; export const useTemplateOnlyReasons = () => [];`,
          // The account hooks ask a server this test does not run; "unknown" blocks nothing, so the tray's limit stays the subject.
          "hooks/useOAuthStatus": `export const useOAuthStatus = () => null; export const OAUTH_CHANGED_EVENT = 'oauth-changed';`,
          "hooks/useGrokStatus": `export const useGrokStatus = () => null;`,
          // The generate slot's account step reads the shared status too; here the account is connected, so the slot is the button the test looks at.
          "form/CostLine": `export const CostLine = () => null;`,
          "hooks/useAccountStatus": `export const useAccountStatus = () => ({ status: { image: { state: "connected" } } });`,
          "composer/GenerateEntrySlot": `export const GenerateEntrySlot = () => null; export const GenerateEntryReason = () => null;`,
        };
        b.onResolve({ filter: /(store\/useAppStore|store\/mpwStore|GenerationSummary|CreditFixtureGenerateButton|ClassicHoldNotice|form\/useCostLine|composer\/TemplateOnlyNotice|hooks\/useOAuthStatus|hooks\/useGrokStatus|form\/CostLine|hooks\/useAccountStatus|composer\/GenerateEntrySlot)$/ }, (args) => {
          const key = Object.keys(modules).find((name) => args.path.endsWith(name.split("/").pop()!));
          return key ? { path: key, namespace: "stand-in" } : undefined;
        });
        b.onLoad({ filter: /.*/, namespace: "stand-in" }, (args) => ({ loader: "js", contents: modules[args.path]! }));
      } }],
    });
    const dir = mkdtempSync(join(tmpdir(), "imggen2-tray-limit-"));
    try {
      const file = join(dir, "tray.cjs");
      writeFileSync(file, result.outputFiles[0]!.text);
      return createRequire(import.meta.url)(file) as {
        tray(locale: string, items: TrayItem[], limit: number): string;
        button(locale: string, count: number, limit: number, extra?: Record<string, unknown>): string;
      };
    } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
  } finally { await stop(); }
}

const generateButton = (html: string): string => html.match(/<button[^>]*generate-btn[^>]*>/)?.[0] ?? "";

test("over the limit: the tray says so in an alert; at the limit it does not, and its add button is off", async () => {
  const { tray } = await renderer();
  const over = tray("en", Array.from({ length: 6 }, (_, n) => item(n)), 5);
  assert.match(over, /<p class="composer__ref-warning" role="alert">This provider accepts up to 5 reference images\. Remove 1 to generate\.<\/p>/);
  assert.match(over, /composer__tray-slot--add"[^>]*disabled/);
  const at = tray("en", Array.from({ length: 5 }, (_, n) => item(n)), 5);
  assert.doesNotMatch(at, /role="alert"/);
  assert.match(at, /composer__tray-slot--add"[^>]*disabled/);
  const room = tray("ko", [item(0)], 5);
  assert.doesNotMatch(room, /role="alert"|disabled/);
  assert.match(tray("ko", Array.from({ length: 4 }, (_, n) => item(n)), 3), /이 공급자는 참조 이미지를 최대 3장까지 지원합니다\. 1장을 제거해야 생성할 수 있습니다\./);
});

test("the generate button cannot be pressed while the tray holds more than the model takes, and says why", async () => {
  const { button } = await renderer();
  const over = generateButton(button("en", 6, 5));
  assert.match(over, /disabled/);
  assert.match(over, /title="This provider accepts up to 5 reference images\. Remove 1 to generate\."/);
  assert.doesNotMatch(generateButton(button("en", 5, 5)), /disabled|title=/);
  assert.doesNotMatch(generateButton(button("en", 0, 0)), /disabled/);
  assert.match(generateButton(button("en", 1, 0)), /disabled/, "a text-to-image model takes none, so one is too many");
  // A missing element keeps its own reason.
  const missing = generateButton(button("en", 6, 5, { missingElementIds: ["e1"] }));
  assert.match(missing, /disabled/);
  assert.doesNotMatch(missing, /Remove 1/);
});

test("Cmd/Ctrl+Enter in the prompt goes through the same refusal, and the tray's limit is the store's", () => {
  const composer = readFileSync(join(root, "ui/src/components/PromptComposer.tsx"), "utf8");
  assert.match(composer, /const submitPrompt = \(\) => \{ if \(missingElementIds\.length > 0\) return; if \(trayItems\.length > maxRefs\) return; if \(onGenerate\)/);
  assert.match(composer, /const maxRefs = useAppStore\(\(s\) => s\.activeReferenceLimit\(\)\)/);
  const store = readFileSync(join(root, "ui/src/store/useAppStore.ts"), "utf8");
  assert.match(store, /capability: activeCapabilityOf\(get\(\)\)/);
});
