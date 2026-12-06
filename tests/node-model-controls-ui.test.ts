import assert from "node:assert/strict";
import { test } from "node:test";
import { loadUiModule } from "./_renderUi.ts";

/**
 * The per-model node controls as the canvas draws them, rendered to markup: the MPW node's variation pick (U3c) appears only for a
 * writer whose batch makes two or more images (two image nodes, or one asked for several), a fal node shows the size, format and seed its own model takes, and the subscription Grok
 * node shows no quality pick (the lane has one quality). Labels and hover text come from the dictionaries, so both languages are read.
 */

interface Rendered {
  setState(patch: Record<string, unknown>): void;
  mpw(data: Record<string, unknown>): string;
  options(data: Record<string, unknown>): string;
}

const load = () => loadUiModule<Rendered>(`
  import { createElement } from "react";
  import { renderToStaticMarkup } from "react-dom/server";
  import { ReactFlowProvider } from "@xyflow/react";
  import { useAppStore } from "./ui/src/store/useAppStore";
  import { PromptWorkflowNode } from "./ui/src/components/node-canvas/PromptWorkflowNode.tsx";
  import { NodeImageOptions } from "./ui/src/components/node-canvas/NodeImageOptions.tsx";
  export const setState = (patch) => { Object.assign(useAppStore.getState(), patch); };
  const base = { prompt: "", clientId: "c", serverNodeId: null, parentServerNodeId: null, imageUrl: null, status: "idle", pendingRequestId: null };
  export const mpw = (data) => renderToStaticMarkup(createElement(ReactFlowProvider, null,
    createElement(PromptWorkflowNode, { id: "mpw", data: { ...base, nodeType: "mpw", ...data }, selected: false })));
  export const options = (data) => renderToStaticMarkup(createElement(NodeImageOptions, { id: "n", data: { ...base, ...data } }));`);

const graph = (targets: string[]) => ({
  graphNodes: [{ id: "mpw", type: "mpwNode", position: { x: 0, y: 0 }, data: { nodeType: "mpw" } },
    ...targets.map((id) => id === "save" ? { id, type: "textSaveNode", position: { x: 0, y: 0 }, data: { nodeType: "text-save" } }
      : { id, type: "imageNode", position: { x: 0, y: 0 }, data: id.startsWith("many") ? { n: 3 } : {} })],
  graphEdges: targets.map((id) => ({ id: `e-${id}`, source: "mpw", target: id, sourceHandle: "prompt-out", targetHandle: "prompt-in" })),
});
const optionTexts = (html: string, label: string): string[] => {
  const select = new RegExp(`${label}<select[^>]*>(.*?)</select>`).exec(html)?.[1];
  assert.ok(select, `a ${label} pick`);
  return [...select.matchAll(/<option[^>]*>([^<]*)<\/option>/g)].map((match) => match[1]!);
};
const draft = (requestOptions: Record<string, unknown>) => ({ workflowDraft: { version: 1, presetIds: [], insertedPrompts: [], promptMode: "direct", requestOptions } });

test("an MPW node whose batch makes two or more images offers the variation pick in the user's language; otherwise it has none", async () => {
  const r = await load();
  r.setState({ locale: "ko", ...graph(["a", "b"]) });
  const ko = r.mpw({ mpwVariation: { spread: "moderate" } });
  assert.deepEqual(optionTexts(ko, "변형 폭"), ["같게", "조금", "보통", "크게"]);
  assert.match(ko, /<option value="moderate" selected="">보통<\/option>/);
  assert.match(ko, /title="이미지를 여러 장 만들 때 장마다 구도·각도·포즈·빛을 얼마나 다르게 지시할지"/);
  r.setState({ locale: "en" });
  const en = r.mpw({});
  assert.deepEqual(optionTexts(en, "Variation"), ["Same", "Subtle", "Moderate", "Wide"]);
  assert.match(en, /title="How differently each image is staged \(framing, angle, pose, light\) when the writer feeds several images"/);
  r.setState({ locale: "ko", ...graph(["a"]) });
  assert.doesNotMatch(r.mpw({ mpwVariation: { spread: "wide" } }), /변형 폭/, "one image node: nothing to vary between");
  r.setState({ locale: "ko", ...graph(["many"]) });
  assert.match(r.mpw({}), /변형 폭/, "one image node asked for three images is a batch of three");
  r.setState(graph(["a", "save"]));
  assert.doesNotMatch(r.mpw({}), /변형 폭/, "a text-save node is not an image node the spread varies");
});

test("a fal node shows the sizes and formats its own model takes; the subscription Grok node shows no quality pick", async () => {
  const r = await load();
  r.setState({ locale: "ko", provider: "grok", imageModel: "grok-imagine-image-2.0", quality: "medium", format: "png", moderation: "low",
    imageToolModel: null, reasoningEffort: "low", webSearchEnabled: false, getResolvedSize: () => "1024x1024", ...graph([]) });
  const seedream = r.options({ provider: "fal", model: "seedream-5-5", size: "fal:16:9:2K", ...draft({ format: "png" }) });
  assert.deepEqual(optionTexts(seedream, "종횡비"), ["1:1", "4:3", "3:4", "16:9", "9:16", "2:3", "3:2", "21:9"], "only the ratios KIE takes");
  assert.deepEqual(optionTexts(seedream, "해상도"), ["1K", "1.5K", "2K"]);
  assert.deepEqual(optionTexts(seedream, "형식"), ["PNG"]);
  assert.doesNotMatch(seedream, /시드/, "no fal model takes a seed any more");
  assert.doesNotMatch(seedream, /품질<select/, "Seedream 5.5 takes no quality");
  const account = r.options({ provider: "grok", model: "grok-imagine-image-2.0", ...draft({ quality: "high" }) });
  assert.doesNotMatch(account, /품질<select/, "the Grok account lane offers no quality pick");
  assert.deepEqual(optionTexts(account, "종횡비").slice(0, 2), ["자동", "1:1"], "its ratio pick is the model's own list");
  assert.match(account, /<option value="19.5:9">19.5:9<\/option>/, "and it carries every ratio the model takes");
  const accountKo = r.options({ provider: "grok", model: "grok-imagine-image-2.0", size: "grok:3:4:auto", ...draft({ quality: "medium" }) });
  assert.match(accountKo, /<option value="3:4" selected="">3:4<\/option>/, "the pick shows the ratio of the size the node holds");
});

test("a Grok node that holds no size shows the panel's ratio, the one the request really carries", async () => {
  const r = await load();
  r.setState({ locale: "ko", provider: "grok", imageModel: "grok-imagine-image-2.0", quality: "medium", format: "png", moderation: "low",
    imageToolModel: null, reasoningEffort: "low", webSearchEnabled: false, getResolvedSize: () => "grok:3:4:1k", ...graph([]) });
  const selected = (html: string) => /<option value="([^"]+)" selected="">/.exec(html.slice(html.indexOf("종횡비")))?.[1];
  assert.equal(selected(r.options({ provider: "grok", model: "grok-imagine-image-2.0", ...draft({ quality: "high" }) })), "3:4", "a node that only has a draft");
  assert.equal(selected(r.options({ provider: "grok", model: "grok-imagine-image-2.0" })), "3:4", "a node with neither");
  assert.equal(selected(r.options({ provider: "grok", model: "grok-imagine-image-2.0", size: "grok:16:9:2k", ...draft({ quality: "medium" }) })), "16:9", "a node's own size wins");
});

test("a NovelAI node, whose request takes its seed from the panel, shows no seed pick", async () => {
  const r = await load();
  r.setState({ locale: "ko", provider: "nai", imageModel: "nai-diffusion-4-5-full", quality: "medium", format: "png", moderation: "low",
    imageToolModel: null, reasoningEffort: "low", webSearchEnabled: false, getResolvedSize: () => "1024x1024", ...graph([]) });
  assert.doesNotMatch(r.options({ provider: "nai", model: "nai-diffusion-4-5-full", ...draft({ seed: 1234 }) }), /시드/);
});
