import assert from "node:assert/strict";
import test from "node:test";
import { instantiateTemplate } from "../shared/workflow/templates.ts";
import {
  BASIC_IMAGE_TEMPLATE, FORM_KEYS, bindingsKeyOf, classicReasonsOf, formBindingsOf, formRouteOf, type FormSource,
} from "../ui/src/lib/basicImageForm.ts";

/**
 * What the create form sends as the values of the template: only keys the template exposes (the
 * server refuses anything else with 422), only the options the lane reads, and the routes the form takes when it is switched to
 * something the template does not carry.
 */

const source = (over: Partial<FormSource> = {}): FormSource => ({
  prompt: "a harbour at dusk", insertedPrompts: [], provider: "oauth", imageModel: "gpt-6-luna", imageToolModel: null,
  quality: "high", format: "png", moderation: "low", reasoningEffort: "low", webSearchEnabled: false, promptMode: "auto", size: "1024x1024",
  count: 1, multimode: false, uiMode: "classic", storyboardActive: false, providerUrlReference: null, referenceImages: [], selectedElementIds: [], videoModelSelected: false, mpw: { enabled: false, engine: "codex", model: "" }, ...over,
});

test("every key the form sends is a key of the template, and the template accepts the values as they are", () => {
  for (const over of [{}, { mpw: { enabled: true, engine: "claude" as const, model: "claude-opus" } }, { referenceImages: ["data:image/png;base64,AAAA"] },
    { provider: "grok" as const, imageModel: "grok-imagine-image" }, { provider: "api" as const, imageModel: "gpt-5.5", imageToolModel: "gpt-image-2.5-sunburst" as const }]) {
    const bindings = formBindingsOf(source(over));
    for (const key of Object.keys(bindings)) assert.ok((FORM_KEYS as readonly string[]).includes(key), `${key} is not a key of the template`);
    const instance = instantiateTemplate(BASIC_IMAGE_TEMPLATE.id, BASIC_IMAGE_TEMPLATE.version, bindings);
    assert.deepEqual(Object.keys(instance.bindings).sort(), Object.keys(bindings).sort(), "nothing was dropped or invented");
  }
});

test("the values are the form's own: prompt, model, size and the options the lane reads", () => {
  const bindings = formBindingsOf(source());
  assert.deepEqual(bindings, {
    prompt: "a harbour at dusk", mpwEnabled: false, provider: "oauth", model: "gpt-6-luna", size: "1024x1024", quality: "high", format: "png",
    moderation: "low", reasoningEffort: "low", webSearchEnabled: false, promptMode: "auto",
  });
});

test("MPW is a switch on the template: engine and model are sent only while it is on", () => {
  assert.equal(Object.hasOwn(formBindingsOf(source()), "mpwEngine"), false);
  assert.equal(Object.hasOwn(formBindingsOf(source()), "mpwModel"), false);
  const on = formBindingsOf(source({ mpw: { enabled: true, engine: "grok", model: "grok-4.3" } }));
  assert.equal(on.mpwEnabled, true);
  assert.equal(on.mpwEngine, "grok");
  assert.equal(on.mpwModel, "grok-4.3");
  assert.equal(Object.hasOwn(formBindingsOf(source({ mpw: { enabled: true, engine: "codex", model: "" } })), "mpwModel"), false, "no empty model is sent");
});

test("an option the lane does not read is not sent", () => {
  const grok = formBindingsOf(source({ provider: "grok", imageModel: "grok-imagine-image" }));
  assert.equal(Object.hasOwn(grok, "moderation"), false);
  assert.equal(Object.hasOwn(grok, "format"), false);
  assert.equal(Object.hasOwn(formBindingsOf(source()), "imageToolModel"), false);
  assert.equal(formBindingsOf(source({ provider: "api", imageModel: "gpt-5.5", imageToolModel: "gpt-image-2.5-sunburst" })).imageToolModel, "gpt-image-2.5-sunburst");
});

test("references go as they are held, and the key is left out when there are none", () => {
  const ref = "data:image/png;base64,AAAA";
  assert.deepEqual(formBindingsOf(source({ referenceImages: [ref, ref] })).references, [ref, ref]);
  assert.equal(Object.hasOwn(formBindingsOf(source()), "references"), false);
});

test("a plain form state is a template run; every feature the template does not carry sends it the classic way", () => {
  assert.equal(formRouteOf(source()).kind, "template");
  const cases: Array<[string, Partial<FormSource>]> = [
    ["surface", { uiMode: "home" }],
    ["mode", { multimode: true }],
    ["count", { count: 2 as never }],
    ["insertedPrompts", { insertedPrompts: [{ id: "a", text: "x" }] }],
    ["storyboard", { storyboardActive: true }],
    ["elements", { selectedElementIds: ["el_1"] }],
    ["urlReference", { providerUrlReference: "https://example.invalid/a.png" }],
    ["provider", { provider: "kie", imageModel: "gpt-image-2-text-to-image" }],
    ["provider", { provider: "nai" }],
  ];
  for (const [reason, over] of cases) {
    const route = formRouteOf(source(over));
    assert.equal(route.kind, "classic", reason);
    assert.ok(route.kind === "classic" && route.reasons.includes(reason as never), `${reason} is named: ${JSON.stringify(classicReasonsOf(source(over)))}`);
  }
});

test("the service lane and NovelAI ask for one image whatever the picker says, so the count alone does not move them", () => {
  assert.deepEqual(classicReasonsOf(source({ provider: "kie", count: 3 as never })), ["provider"]);
});

test("one key for one wish: the same values give the same key, any change gives another, and a picture is a hash, not megabytes", () => {
  const a = bindingsKeyOf(formBindingsOf(source()));
  assert.equal(a, bindingsKeyOf(formBindingsOf(source())));
  assert.notEqual(a, bindingsKeyOf(formBindingsOf(source({ prompt: "a quarry at noon" }))));
  const big = `data:image/png;base64,${"A".repeat(1_000_000)}`;
  const withBig = bindingsKeyOf(formBindingsOf(source({ referenceImages: [big] })));
  assert.ok(withBig.length < 500, "the key stays small");
  assert.notEqual(withBig, bindingsKeyOf(formBindingsOf(source({ referenceImages: [`${big}B`] }))));
});

test("a model that rewrites prompts itself gets no MPW in the form's bindings, whatever the saved switch says; other models keep it", () => {
  const on = { enabled: true, engine: "codex" as const, model: "gpt-6-luna" };
  const held = formBindingsOf(source({ provider: "fal", imageModel: "seedream-5-0-pro", mpw: on }));
  assert.equal(held.mpwEnabled, false);
  assert.equal(Object.hasOwn(held, "mpwEngine"), false);
  assert.equal(Object.hasOwn(held, "mpwModel"), false);
  const kept = formBindingsOf(source({ provider: "oauth", imageModel: "gpt-6-luna", mpw: on }));
  assert.equal(kept.mpwEnabled, true);
  assert.equal(kept.mpwEngine, "codex");
});
