import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { instantiateTemplate } from "../shared/workflow/templates.ts";
import { buildServerModelCapabilities } from "../lib/modelCapabilities.ts";
import {
  BASIC_IMAGE_TEMPLATE, FORM_KEYS, classicReasonsOf, formBindingsOf, formRouteOf, laneIsTemplateOnly, lanePinsOneImage, laneSelectable,
  laneTakesTemplate, templateOnlyBlockOf, type FormSource,
} from "../ui/src/lib/basicImageForm.ts";
import { CORE_PROVIDER_IDS, PROVIDER_MODELS, PROVIDER_SURFACE_SUPPORT } from "../ui/src/generated/providers.ts";
import { holdReasonText } from "../ui/src/lib/holdReason.ts";
import { GEMINI_IMAGE_MODEL_OPTIONS, IMAGE_MODEL_OPTIONS, getImageModelOptionsForProvider } from "../ui/src/lib/imageModels.ts";
import { imageRequestOptions } from "../ui/src/lib/imageOptionSupport.ts";
import { creditRowsOf, type CreditRows } from "../ui/src/lib/creditRow.ts";
import type { CreditSurfaceState } from "../ui/src/lib/creditPlanModel.ts";
import { buildCoreLaneGroups } from "../ui/src/lib/laneRows.ts";
import { foreignRatioTierSize, ratioTierFamilyOf, resolveFalSize } from "../ui/src/lib/ratioTierSize.ts";
import { loadRealStorePage } from "./_realStorePage.ts";
import en from "../ui/src/i18n/en.json" with { type: "json" };
import ko from "../ui/src/i18n/ko.json" with { type: "json" };
import zhHans from "../ui/src/i18n/zh-Hans.json" with { type: "json" };
import zhHant from "../ui/src/i18n/zh-Hant.json" with { type: "json" };

/**
 * Choosing the fal lane in the create form (P5b S11c): which lanes the lists let the user pick, the form that only a template run
 * can carry, the one image per request, the ratio-and-tier size and what a lane switch does to it, and the words for a request
 * in doubt. fal is never reached: nothing here sends anything.
 */

const source = (over: Partial<FormSource> = {}): FormSource => ({
  prompt: "a harbour at dusk", insertedPrompts: [], provider: "fal", imageModel: "gpt-image-2-5-flare", imageToolModel: null,
  quality: "low", format: "png", moderation: "low", reasoningEffort: "low", webSearchEnabled: false, promptMode: "auto", size: "fal:1:1:1K",
  count: 1, multimode: false, uiMode: "classic", storyboardActive: false, providerUrlReference: null, referenceImages: [], selectedElementIds: [], videoModelSelected: false, mpw: { enabled: false, engine: "codex", model: "" }, ...over,
});

test("fal is a lane the lists let the user pick although the classic surface refuses it; it is the only template-only lane", () => {
  assert.deepEqual(CORE_PROVIDER_IDS.filter(laneIsTemplateOnly), ["fal"]);
  assert.equal(PROVIDER_SURFACE_SUPPORT.fal.generate.supported, false, "this is why the old rule hid it");
  assert.equal(laneSelectable("fal"), true);
  for (const id of CORE_PROVIDER_IDS) {
    if (PROVIDER_SURFACE_SUPPORT[id].generate.supported) assert.equal(laneSelectable(id), true, `${id} stays selectable`);
  }
  assert.equal(laneSelectable("not-a-lane"), false);
  assert.equal(laneIsTemplateOnly("not-a-lane"), false);
  // NovelAI and KIE keep the classic request; neither is template-only, and no lane that has a classic request is.
  assert.equal(laneTakesTemplate("nai"), false);
  assert.equal(laneTakesTemplate("kie"), false);
  assert.equal(laneTakesTemplate("fal"), true);
});

test("one image per request is a property of the lane: NovelAI, KIE and the template-only lane", () => {
  assert.deepEqual(CORE_PROVIDER_IDS.filter(lanePinsOneImage).sort(), ["fal", "kie", "nai"]);
  // The picker may say 5; a fal form is still one template run, never a "count" reason for the classic request.
  const route = formRouteOf(source({ count: 5 }));
  assert.equal(route.kind, "template");
  assert.equal(Object.hasOwn((route as { bindings: object }).bindings, "count"), false);
  assert.deepEqual(classicReasonsOf(source({ provider: "oauth", imageModel: "gpt-6-luna", count: 5 })), ["count"], "any other lane still falls to the classic request");
});

test("a fal form is a template run with the fal options only: ratio-tier size, quality, format, no moderation", () => {
  const bindings = formBindingsOf(source({ size: "fal:3:2:2K" }));
  assert.deepEqual(bindings, { prompt: "a harbour at dusk", mpwEnabled: false, provider: "fal", model: "seedream-5-5", size: "fal:3:2:2K", format: "png", promptMode: "auto" });
  for (const key of Object.keys(bindings)) assert.ok((FORM_KEYS as readonly string[]).includes(key), `${key} is a key of the template`);
  assert.doesNotThrow(() => instantiateTemplate(BASIC_IMAGE_TEMPLATE.id, BASIC_IMAGE_TEMPLATE.version, bindings));
  const retired = formBindingsOf(source({ imageModel: "nano-banana-2", size: "fal:16:9:1K" }));
  assert.equal(retired.model, "seedream-5-5", "a retired fal model resolves to the one KIE serves");
  assert.equal(retired.size, "fal:16:9:1K");
});

test("what only the classic request carries stops a fal form before anything is sent; every other lane falls back to that request", () => {
  const cases: Array<[string, Partial<FormSource>, string[]]> = [
    ["inserted prompts", { insertedPrompts: [{}] }, ["insertedPrompts"]],
    ["storyboard", { storyboardActive: true }, ["storyboard"]],
    ["elements", { selectedElementIds: ["e1"] }, ["elements"]],
    ["url reference", { providerUrlReference: "https://example.invalid/a.png" }, ["urlReference"]],
    ["several at once, in the order the form lists them", { storyboardActive: true, selectedElementIds: ["e1"] }, ["storyboard", "elements"]],
  ];
  for (const [name, over, reasons] of cases) {
    assert.deepEqual(templateOnlyBlockOf(source(over)), reasons, name);
    assert.equal(formRouteOf(source(over)).kind, "classic", `${name}: the route is the classic one, which refuses fal`);
    assert.deepEqual(templateOnlyBlockOf(source({ ...over, provider: "oauth", imageModel: "gpt-6-luna", size: "1024x1024" })), [], `${name}: GPT falls back instead of being stopped`);
  }
  assert.deepEqual(templateOnlyBlockOf(source()), [], "a plain fal form is not stopped");
  // The screen makes no difference to a lane that only a template run can use (the home composer sends the same run); every other lane keeps its request there.
  for (const uiMode of ["home", "node", "agent"]) {
    assert.deepEqual(templateOnlyBlockOf(source({ uiMode })), [], `fal from ${uiMode}`);
    assert.equal(formRouteOf(source({ uiMode })).kind, "template", `fal from ${uiMode}`);
    assert.deepEqual(classicReasonsOf(source({ uiMode, provider: "oauth", imageModel: "gpt-6-luna", size: "1024x1024" })), ["surface"], `GPT from ${uiMode}`);
  }
  // Multimode left on by another lane does not stop fal: its surface has no multimode, so the mode is an image.
  assert.deepEqual(templateOnlyBlockOf(source({ multimode: true })), []);
  assert.equal(formRouteOf(source({ multimode: true })).kind, "template");
});

test("the fal picker and the execution registry hold only the model KIE serves", () => {
  const rows = getImageModelOptionsForProvider("fal");
  assert.deepEqual(rows.map((row) => row.value), ['seedream-5-5'], 'fal is retired: only the model KIE serves is offered');
  assert.deepEqual([...PROVIDER_MODELS.fal.image], ['seedream-5-5']);
  assert.deepEqual(rows.map((row) => row.shortLabel), ['Seedream 5.5']);
  assert.ok(rows.every((row) => row.providerHint === "fal"));
  for (const lane of ["agy", "gemini-api"] as const) {
    const gemini = getImageModelOptionsForProvider(lane);
    assert.ok(gemini.every((row) => row.providerHint !== "fal"), `${lane} lists no fal row`);
  }
  assert.ok(GEMINI_IMAGE_MODEL_OPTIONS.every((row) => row.providerHint !== "fal"));
  const tags = IMAGE_MODEL_OPTIONS.map((row) => `${row.providerHint ?? ""}:${row.value}`);
  assert.equal(new Set(tags).size, tags.length, "one row per lane-tagged value");
  const oauth = getImageModelOptionsForProvider("oauth").map((row) => row.value);
  assert.ok(!oauth.includes("gpt-image-2-5-flare"), "and the GPT lane lists no fal model");
});

test("the lane list: fal is pickable in both builds, with its credit chip; only a credit state with no cloud, or a lane that is not ready, says it cannot run", () => {
  const capabilities = buildServerModelCapabilities(12).capabilities;
  const t = (key: string) => key;
  const base = { t, capabilities, connectionOf: () => "connected" as const, selectedLane: "oauth" };
  const catalog = { fal: { status: "ready" as const, models: { image: [], video: [] } }, oauth: { status: "ready" as const, models: { image: [], video: [] } } };
  const find = (groups: ReturnType<typeof buildCoreLaneGroups>) => groups.flatMap((group) => group.items).find((item) => item.value === "core:fal");
  const rows = (state: CreditSurfaceState, devUi: boolean): CreditRows => creditRowsOf(state, t, devUi);
  const lane = (state: CreditSurfaceState, devUi: boolean, laneCatalog: Record<string, unknown> = catalog) =>
    find(buildCoreLaneGroups({ ...base, devUi, laneCatalog: laneCatalog as never, credit: rows(state, devUi) }));
  // No cloud (the credit state is unavailable): it is chipped as coming soon and its row is closed.
  assert.deepEqual(lane("unavailable", false)?.chips, ["credits", "soon"]);
  assert.equal(lane("unavailable", false)?.disabled, true);
  // Every other state is a credits row that can be picked: signed out, unregistered, checking and failed say so after the chip.
  for (const state of ["loading", "signedOut", "betaRequired", "readyBeta", "ready", "error"] as const) {
    const product = lane(state, false);
    assert.ok(product, "listed in a product build");
    assert.notEqual(product.disabled, true, state);
    assert.deepEqual(product.chips, ["credits"], state);
  }
  assert.equal(lane("signedOut", false)?.note, "credit.row.signedOut");
  assert.equal(lane("betaRequired", false)?.note, "credit.row.betaRequired");
  assert.equal(lane("loading", false)?.note, "credit.row.loading");
  assert.equal(lane("error", false)?.note, "credit.row.error");
  assert.equal(lane("ready", false)?.note, undefined, "a ready row with no price says nothing after its chip");
  const dev = lane("unavailable", true);
  assert.notEqual(dev?.disabled, true);
  assert.deepEqual(dev?.chips, ["credits"], "a development build with the lane ready can run it");
  const keyMissing = { fal: { status: "key-missing", models: { image: [], video: [] } } };
  const notReady = lane("ready", true, keyMissing);
  assert.notEqual(notReady?.disabled, true, "picking it is allowed; running it is the button's to stop");
  assert.deepEqual(notReady?.chips, ["credits"], "a lane that is not ready says so with its own badge, not 'coming soon'");
  assert.equal(notReady?.note, "model.laneKeyMissing");
  // A product build has no key to miss: the server reports the signed-out credit lane as key-missing, and the credit state says what is wrong.
  const signedOutKey = lane("signedOut", false, keyMissing);
  assert.equal(signedOutKey?.note, "credit.row.signedOut", "signed out with the lane key-missing says to sign in, not that a key is missing");
  assert.notEqual(signedOutKey?.disabled, true);
  const groups = buildCoreLaneGroups({ ...base, devUi: false, laneCatalog: keyMissing as never, credit: rows("signedOut", false) });
  assert.ok(!groups.some((group) => group.trailing && group.items.some((item) => item.value === "core:fal")), "and the row is not filed under the lanes that cannot run");
});

test("a ratio-and-tier size belongs to its lane's picker: another lane's value is foreign, and fal reads a square pixel size as that ratio", () => {
  assert.equal(ratioTierFamilyOf("fal:16:9:2K"), "fal");
  assert.equal(ratioTierFamilyOf("kie:16:9:2K"), "kie");
  assert.equal(ratioTierFamilyOf("fal:16:9:9K"), null);
  assert.equal(ratioTierFamilyOf("1024x1024"), null);
  assert.equal(foreignRatioTierSize("fal", "kie:auto:1K"), true);
  assert.equal(foreignRatioTierSize("kie", "fal:3:2:1K"), true);
  assert.equal(foreignRatioTierSize("oauth", "fal:3:2:1K"), true);
  assert.equal(foreignRatioTierSize("fal", "fal:3:2:1K"), false);
  assert.equal(foreignRatioTierSize("oauth", "1536x1024"), false);
  assert.equal(resolveFalSize("fal:21:9:4K"), "fal:21:9:4K");
  assert.equal(resolveFalSize("2048x2048"), "fal:1:1:2K");
  for (const odd of ["auto", "custom", "1536x1024", "kie:auto:1K", undefined]) assert.equal(resolveFalSize(odd), "fal:1:1:1K");
});

test("the request options keep a size only on the lane it belongs to", () => {
  const values = { quality: "low", format: "png", moderation: "low", size: "fal:3:2:1K" } as const;
  const fal = imageRequestOptions("fal", "seedream-5-5", values);
  assert.equal(fal.size, "fal:3:2:1K");
  assert.equal(Object.hasOwn(fal, "quality"), false, "Seedream 5.5 takes no quality");
  assert.equal(fal.format, "png");
  assert.equal(Object.hasOwn(fal, "moderation"), false, "fal reads no moderation");
  assert.equal(imageRequestOptions("fal", "seedream-5-5", { ...values, size: "kie:auto:1K" }).size, undefined);
  assert.equal(imageRequestOptions("fal", "seedream-5-5", { ...values, size: "1024x1024" }).size, "1024x1024", "a square pixel size is read by the server as 1:1");
  assert.equal(imageRequestOptions("oauth", "gpt-6-luna", values).size, undefined);
  assert.equal(imageRequestOptions("kie", "gpt-image-2-text-to-image", values).size, undefined);
});

interface Page {
  useAppStore: { getState(): Record<string, unknown> & { setProvider(p: string): void; setSizePreset(s: string): void; getResolvedSize(): string; setImageModel(m: string): void }; setState(s: object): void };
  isSizePreset(value: unknown): boolean;
  formValueIsApplicable(key: string, value: unknown): boolean;
}
const page = (): Promise<Page> => loadRealStorePage<Page>(`
  import { useAppStore } from "./ui/src/store/useAppStore";
  import { isSizePreset } from "./ui/src/store/storePersistence";
  import { formValueIsApplicable } from "./ui/src/store/applyFormBindings";
  export { useAppStore, isSizePreset, formValueIsApplicable };`);

test("a lane switch drops the ratio-and-tier size of the other lane, and fal resolves its own size", async () => {
  const { useAppStore, isSizePreset, formValueIsApplicable } = await page();
  const state = () => useAppStore.getState();
  useAppStore.setState({ provider: "oauth", imageModel: "gpt-6-luna", sizePreset: "1024x1024" });
  state().setSizePreset("kie:16:9:2K");
  state().setProvider("fal");
  assert.equal(state().provider, "fal");
  assert.equal(state().imageModel, "seedream-5-5", "the lane's default model");
  assert.equal(state().sizePreset, "1024x1024", "KIE's size means nothing to fal");
  assert.equal(state().getResolvedSize(), "fal:1:1:1K");
  state().setSizePreset("fal:16:9:2K");
  assert.equal(state().getResolvedSize(), "fal:16:9:2K");
  state().setImageModel("seedream-5-5");
  assert.equal(state().getResolvedSize(), "fal:16:9:2K", "the size is the lane's, not the model's");
  state().setProvider("oauth");
  assert.equal(state().sizePreset, "1024x1024");
  assert.equal(state().getResolvedSize(), "1024x1024");
  state().setProvider("fal");
  state().setSizePreset("fal:3:2:4K");
  state().setProvider("kie");
  assert.equal(state().sizePreset, "1024x1024", "fal's size means nothing to KIE");
  assert.equal(state().getResolvedSize(), "1024x1024", "which KIE reads as 1:1 at 1K");
  // What is saved and read back: a fal size is a valid preset, a made-up one is not.
  assert.equal(isSizePreset("fal:3:2:4K"), true);
  assert.equal(isSizePreset("fal:1:1:9K"), false);
  assert.equal(isSizePreset("fal:7:3:1K"), true, "the format alone decides: the size of a retired model is still read");
  assert.equal(isSizePreset("kie:auto:1K"), true);
  // And "open as form" / "restore settings" of a fal result can take its values back.
  assert.equal(formValueIsApplicable("provider", "fal"), true);
  assert.equal(formValueIsApplicable("model", "seedream-5-5"), true);
  assert.equal(formValueIsApplicable("model", "gpt-image-2-5-flare"), false, "a retired model is not put back on the form");
  assert.equal(formValueIsApplicable("size", "fal:21:9:2K"), true);
  assert.equal(formValueIsApplicable("size", "fal:21:9:9K"), false);
});

const dictionaries = { ko, en, "zh-Hans": zhHans, "zh-Hant": zhHant } as const;
const translator = (locale: keyof typeof dictionaries) => (key: string): string => {
  const value = key.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], dictionaries[locale]);
  assert.equal(typeof value, "string", `${locale}: ${key} exists`);
  return value as string;
};

test("every outcome-unknown fal code has words of its own or a shared one, in all four languages, and none of them promises a refund", () => {
  const classify = readFileSync(new URL("../lib/engine/classify.ts", import.meta.url), "utf8");
  const unknown = classify.slice(classify.indexOf("const UNKNOWN_CODES"), classify.indexOf("]);", classify.indexOf("const UNKNOWN_CODES")));
  const codes = [...unknown.matchAll(/"(FAL_[A-Z_]+)"/g)].map((match) => match[1]!);
  assert.ok(codes.length >= 10, "the list was read");
  for (const locale of Object.keys(dictionaries) as Array<keyof typeof dictionaries>) {
    const t = translator(locale);
    const other = holdReasonText(t, null);
    const seen = new Set<string>();
    for (const code of codes) {
      const text = holdReasonText(t, code);
      assert.notEqual(text, other, `${locale}: ${code} is not left to the catch-all`);
      assert.doesNotMatch(text, /\{\w+\}|hold\.reason/, `${locale}: ${code}`);
      assert.doesNotMatch(text, /돌려|환불|반환|refund|returned|restor|退还|退款|返还|返還/i, `${locale}: ${code} promises nothing back`);
      seen.add(text);
    }
    assert.ok(seen.size >= 5, `${locale}: the codes are told apart`);
  }
  for (const known of ["NETWORK_FAILED", "CANCELED_AFTER_SUBMIT", "JOB_TRACKING_TIMEOUT", "ENGINE_RECOVERED", "RESULT_PARTIAL"]) {
    assert.notEqual(holdReasonText(translator("en"), known), holdReasonText(translator("en"), "FAL_TASK_FAILED_OTHER"), `${known} keeps its own words`);
  }
});
