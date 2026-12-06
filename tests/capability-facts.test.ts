import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { build, stop } from "esbuild";
import { buildServerModelCapabilities } from "../lib/modelCapabilities.ts";
import type { ModelCapability } from "../shared/capability/schema.ts";
import { selectModelCapability } from "../shared/capability/select.ts";
import { activeCapabilityOf, capabilityFactsOf, type CapabilitySelectionState } from "../ui/src/lib/capabilityFacts.ts";

/**
 * What the form says about the selected model (P5b S3): which capability the form selection resolves to, the three chips and the
 * details list for each size guarantee and each kind of billing, and the note under the size controls for a model that is
 * only asked for a shape. The numbers come from the server's capability list, so the fixtures are that list.
 */

const root = fileURLToPath(new URL("../", import.meta.url));
const list = buildServerModelCapabilities(20).capabilities;
const find = (lane: string, model: string, renderer?: string | null): ModelCapability => {
  const found = selectModelCapability(list, { lane, model, ...(renderer === undefined ? {} : { renderer }) });
  assert.ok(found, `${lane}/${model}`);
  return found;
};
const luna = find("oauth", "gpt-6-luna");
const grok = find("grok", "grok-imagine-image");
const apiLuna = find("api", "gpt-5.6-luna", null);
const kie = find("kie", "gpt-image-2-text-to-image");
const exact: ModelCapability = { ...luna, outputSize: "exact", outputSizeEvidence: undefined } as ModelCapability;

const base: CapabilitySelectionState = {
  modelCapabilities: list, provider: "oauth", imageModel: "gpt-6-luna", imageToolModel: null, videoModelSelected: false,
};

test("the form selection resolves to one capability, and to none where the list has nothing to say", () => {
  assert.equal(activeCapabilityOf(base), luna);
  assert.equal(activeCapabilityOf({ ...base, provider: "grok", imageModel: "grok-imagine-image" }), grok);
  // The renderer is chosen only on the API lane.
  assert.equal(activeCapabilityOf({ ...base, provider: "api", imageModel: "gpt-5.5", imageToolModel: "gpt-image-2.5-sunburst" })?.renderer, "gpt-image-2.5-sunburst");
  assert.equal(activeCapabilityOf({ ...base, imageToolModel: "gpt-image-2.5-sunburst" }), luna, "a renderer left over from the API lane hides nothing");
  assert.equal(activeCapabilityOf({ ...base, modelCapabilities: null }), undefined, "list not loaded");
  assert.equal(activeCapabilityOf({ ...base, imageModel: "not-a-model" }), undefined);
  assert.equal(activeCapabilityOf({ ...base, provider: "comfy" }), undefined, "ComfyUI models exist only at run time");
  assert.equal(activeCapabilityOf({ ...base, videoModelSelected: "grok-imagine-video" }), undefined);
});

test("the facts are the capability's own numbers, nothing added", () => {
  const facts = capabilityFactsOf(luna);
  assert.deepEqual({ maxRefs: facts.maxRefs, editRefs: facts.editRefs, size: facts.size, billing: facts.billing }, { maxRefs: 16, editRefs: 16, size: "unverified", billing: "subscription" });
  assert.equal(facts.sizeEvidence, null);
  assert.equal(facts.renderer, "gpt-image-2.6-sunburst");
  assert.equal(capabilityFactsOf(exact).sizeEvidence, null);
  assert.equal(capabilityFactsOf(kie).maxRefs, 0);
});

type Render = (props: { locale: string; capability?: ModelCapability; open?: boolean; state?: Record<string, unknown>; part?: string }) => string;

async function renderer(): Promise<Render> {
  try {
    const result = await build({
      stdin: { resolveDir: root, loader: "tsx", contents: `
        import { createElement } from "react";
        import { renderToStaticMarkup } from "react-dom/server";
        import { CapabilityFacts, SelectedModelFacts, SizeRatioNote } from "./ui/src/components/form/CapabilityFacts.tsx";
        import { useAppStore } from "./ui/src/store/useAppStore";
        export function render({ locale, capability, open, state, part }) {
          Object.assign(useAppStore.getState(), { locale }, state ?? {});
          const element = part === "selected" ? createElement(SelectedModelFacts)
            : part === "note" ? createElement(SizeRatioNote)
            : createElement(CapabilityFacts, { capability, defaultOpen: open });
          return renderToStaticMarkup(element);
        }` },
      loader: { ".css": "empty" }, bundle: true, write: false, platform: "node", format: "cjs", logLevel: "silent", jsx: "automatic",
      nodePaths: [fileURLToPath(new URL("../ui/node_modules", import.meta.url))],
      define: { "process.env.NODE_ENV": '"production"' },
      plugins: [{ name: "store-stand-in", setup(b) {
        b.onResolve({ filter: /store\/useAppStore$/ }, () => ({ path: "stand-in", namespace: "stand-in" }));
        b.onLoad({ filter: /.*/, namespace: "stand-in" }, () => ({ loader: "js", contents: `
          // What the chips under the model read as well (the option chips: size, quality, count): the defaults of a fresh form.
          const state = { locale: "ko", uiMode: "classic", quality: "medium", count: 1, multimode: false, multimodeMaxImages: 4, referenceImages: [],
            providerUrlReference: null, referenceLimit: null, videoResolution: "720p", videoAspectRatio: "16:9", comfyWorkflow: null, comfyVideoWorkflow: null,
            getResolvedSize: () => "1024x1024" };
          export const useAppStore = Object.assign((select) => select(state), { getState: () => state });` }));
      } }],
    });
    const dir = mkdtempSync(join(tmpdir(), "imggen2-capability-facts-"));
    try {
      const file = join(dir, "facts.cjs");
      writeFileSync(file, result.outputFiles[0]!.text);
      const module = createRequire(import.meta.url)(file) as { render: Render };
      return (props) => module.render(props);
    } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
  } finally { await stop(); }
}

const chips = (html: string): string[] => [...html.matchAll(/<li class="capability-chip"[^>]*>([^<]*)<\/li>/g)].map((m) => m[1]!);

test("three chips for each size guarantee and each kind of billing, in Korean and English", async () => {
  const render = await renderer();
  const cases: Array<[string, ModelCapability, string[], string[]]> = [
    ["unverified + subscription (Codex)", luna, ["참조 최대 16장", "크기가 달라질 수 있음", "내 계정"], ["Up to 16 reference image(s)", "Size may differ", "Your account"]],
    ["ratio-only + subscription (Grok)", grok, ["참조 최대 5장", "비율만 보장", "내 계정"], ["Up to 5 reference image(s)", "Aspect ratio only", "Your account"]],
    ["exact + subscription", exact, ["참조 최대 16장", "크기 정확히 보장", "내 계정"], ["Up to 16 reference image(s)", "Exact size guaranteed", "Your account"]],
    ["unverified + dev (API)", apiLuna, ["참조 최대 20장", "크기가 달라질 수 있음", "개발용"], ["Up to 20 reference image(s)", "Size may differ", "Development"]],
    ["ratio-only + credits (kie)", kie, ["참조 최대 0장", "비율만 보장", "크레딧"], ["Up to 0 reference image(s)", "Aspect ratio only", "Credits"]],
  ];
  for (const [name, capability, ko, en] of cases) {
    assert.deepEqual(chips(render({ locale: "ko", capability })), ko, `ko ${name}`);
    assert.deepEqual(chips(render({ locale: "en", capability })), en, `en ${name}`);
  }
  for (const locale of ["zh-Hans", "zh-Hant"]) {
    const html = render({ locale, capability: luna });
    assert.equal(chips(html).length, 3, locale);
    assert.doesNotMatch(chips(html).join(), /capability\.|\{/, `${locale} has every key and fills every variable`);
  }
});

test("the chips are a labelled list and the details control is a disclosure that starts closed", async () => {
  const render = await renderer();
  const html = render({ locale: "en", capability: luna });
  assert.match(html, /<ul class="capability-facts__chips" aria-label="Selected model conditions">/);
  const more = html.match(/<button[^>]*capability-facts__more[^>]*>[^<]*<\/button>/)?.[0] ?? "";
  assert.match(more, /type="button"/);
  assert.match(more, /aria-expanded="false"/);
  assert.match(more, /aria-controls="[^"]+"/);
  assert.match(more, />Details</);
  assert.doesNotMatch(html, /<dl/);
  assert.doesNotMatch(more, /title=/, "no title tooltip");
});

test("opened, the details list the same facts as the readiness popup's list, and the measurement behind a size claim", async () => {
  const render = await renderer();
  const html = render({ locale: "en", capability: luna, open: true });
  assert.match(html, /<dl id="([^"]+)" class="capability-facts__panel provider-readiness__facts" aria-label="Selected model details">/);
  assert.equal(html.match(/aria-controls="([^"]+)"/)?.[1], html.match(/<dl id="([^"]+)"/)?.[1], "the button controls the list");
  assert.match(html, /aria-expanded="true"/);
  const row = (label: string) => html.match(new RegExp(`<dt>${label}</dt><dd>([^<]*)</dd>`))?.[1];
  assert.equal(row("Reference images"), "Generate 16 · Edit 16");
  assert.equal(row("Output size"), "Size may differ");
  assert.equal(row("Measurement"), undefined);
  assert.equal(row("Billing"), "Your account");
  assert.equal(row("Operations"), "Edit · Mask");
  assert.equal(row("Check the result again"), "No");
  assert.equal(row("Stop the work"), "No");
  assert.equal(row("Renderer"), "gpt-image-2.6-sunburst");
  const korean = render({ locale: "ko", capability: luna, open: true });
  assert.match(korean, /<dt>참조 이미지<\/dt><dd>생성 16장 · 편집 16장<\/dd>/);
  assert.match(korean, /<dt>과금<\/dt><dd>내 계정<\/dd>/);
  // A model without a measurement or a separate renderer has no such rows, so nothing is shown as unknown.
  const plain = render({ locale: "en", capability: exact, open: true });
  assert.doesNotMatch(plain, /Measurement/);
  const noRenderer = render({ locale: "en", capability: apiLuna, open: true });
  assert.doesNotMatch(noRenderer, /Renderer/);
});

test("a model the list does not know shows no chips at all", async () => {
  const render = await renderer();
  assert.equal(render({ locale: "ko", capability: undefined }), "");
  // The option chips (size, quality, count) come from the model's controls, not from the capability list: only the facts of the list are absent.
  const unknown = render({ locale: "ko", part: "selected", state: { ...base, modelCapabilities: null } });
  assert.deepEqual(chips(unknown), []);
  assert.doesNotMatch(unknown, /capability-facts/);
});

test("the connected chips follow the form selection", async () => {
  const render = await renderer();
  const html = render({ locale: "en", part: "selected", state: { ...base, provider: "grok", imageModel: "grok-imagine-image" } });
  assert.deepEqual(chips(html), ["Up to 5 reference image(s)", "Aspect ratio only", "Your account"]);
});

test("the size note appears only for a model that is asked for a shape", async () => {
  const render = await renderer();
  const note = (state: Record<string, unknown>) => render({ locale: "en", part: "note", state: { ...base, ...state } });
  assert.match(note({ provider: "grok", imageModel: "grok-imagine-image" }), /<span id="capability-ratio-help" hidden="">The requested size sets the aspect ratio; the actual pixels may differ<\/span>/);
  assert.equal(note({}), "", "unverified (Codex) has its own existing hint");
  assert.equal(note({ modelCapabilities: null }), "");
  assert.match(render({ locale: "ko", part: "note", state: { ...base, provider: "gemini-api", imageModel: "nano-banana-2" } }), /요청 크기는 비율 기준이며 실제 픽셀은 달라질 수 있습니다/);
});

test("the option chips of the selected model: size, quality and count where the model has them, one button each, and none for a lane with its own controls", async () => {
  const render = await renderer();
  const chipButtons = (html: string) => [...html.matchAll(/data-testid="option-chip-(\w+)"/g)].map((match) => match[1]);
  assert.deepEqual(chipButtons(render({ locale: "ko", part: "selected", state: { ...base } })), ["size", "quality", "count"]);
  // ComfyUI, NovelAI and a video model each have a panel of their own; KIE has no count.
  assert.deepEqual(chipButtons(render({ locale: "ko", part: "selected", state: { ...base, provider: "comfy" } })), []);
  assert.deepEqual(chipButtons(render({ locale: "ko", part: "selected", state: { ...base, videoModelSelected: "grok-imagine-video" } })), []);
  assert.ok(!chipButtons(render({ locale: "ko", part: "selected", state: { ...base, provider: "kie", imageModel: "gpt-image-2-text-to-image" } })).includes("count"));
  // A chip names the option and its value now; it is the one place the create form's chips live (the generation controls panel, the node's, draws none).
  const html = render({ locale: "ko", part: "selected", state: { ...base } });
  assert.match(html, /aria-label="크기 1:1 · 1024×1024"/);
  assert.match(html, /aria-label="품질 중간"/);
  assert.match(html, /aria-label="개수 1장"/);
  const panel = readFileSync(join(root, "ui/src/components/GenerationControlsPanel.tsx"), "utf8");
  assert.doesNotMatch(panel, /<OptionChips|option-chip/, "no chip line in the generation controls panel");
});

test("the wiring: the create form shows the chips under the model selector and the size note follows the size controls", () => {
  const form = readFileSync(join(root, "ui/src/components/classic/CreateInputs.tsx"), "utf8");
  // From the first result on the chips sit under the model selector; before it they are in the form's folded "more" part with the rest.
  assert.match(form, /<GenProviderModelSelect effortInMenu=\{false\} showChips=\{false\} formConnectHint \/>\{firstRun \? null : <SelectedModelFacts \/>\}/);
  assert.match(form, /<Collapsible[^>]*defaultIsOpen=\{false\}[^>]*>\s*<SelectedModelFacts \/>/);
  const panel = readFileSync(join(root, "ui/src/components/GenerationControlsPanel.tsx"), "utf8");
  assert.match(panel, /<\/>\s*\)\}\s*<SizeRatioNote \/>\s*\{foldDetails\s*\?[^]*?:\s*formatControls\}/);
  const css = readFileSync(join(root, "ui/src/index.css"), "utf8");
  assert.match(css, /@import "\.\/styles\/capability-facts\.css";/);
});
