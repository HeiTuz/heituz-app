import assert from "node:assert/strict";
import { before, test } from "node:test";
import { loadUiModule } from "./_renderUi.ts";
import { closestStyleRatio, feedPhotoStyle, STYLE_ASPECT_RATIOS, styleRatioOfSize, styleSizeForRatio } from "../ui/src/lib/photoStyles.ts";
import { mapSizeToGrokImageParams } from "../lib/grokSizeMapper.ts";
import { gptImageSizeProblem } from "../lib/gptImageSize.ts";
import { REGISTRY } from "../lib/providers/registry.ts";

/**
 * The 4:5 ratio on the styles screen: the subscription image lane sends it as 1024x1280, and a lane whose own ratio list has no
 * 4:5 (Grok, where the server would send "auto" in its place) neither offers it nor sends it.
 */

interface Lane { provider: string; imageModel: string; resolved: string }
interface Loaded {
  styleRatioChoices(state: unknown): readonly string[];
  buildRequest(style: unknown, references: string[], ratio: string, state: unknown): { size?: string; provider: string };
}

let ui: Loaded;
before(async () => {
  ui = await loadUiModule<Loaded>(`export { styleRatioChoices, buildRequest } from "./ui/src/components/styles/styleRunStore";`);
});

const stateOf = ({ provider, imageModel, resolved }: Lane) => ({ provider, imageModel, comfyWorkflow: null, quality: "medium", format: "png",
  moderation: "low", getResolvedSize: () => resolved });
const without = (ratio: string) => STYLE_ASPECT_RATIOS.filter((value) => value !== ratio);
const look = (aspect: string | null) => feedPhotoStyle({ id: "look", title: "Look", family: "portrait", cover: "/look.webp", prompt: "a look", aspect });

const GROK: Lane = { provider: "grok", imageModel: "grok-imagine-image-2.0", resolved: "grok:1:1:2k" };
const OAUTH: Lane = { provider: "oauth", imageModel: "gpt-6.1-sol", resolved: "1024x1024" };

test("a 4:5 look is 4:5 on the styles screen and asks the pixel lanes for 1024x1280, a size the GPT lane takes", () => {
  const style = look("4:5");
  assert.equal(style.size, "1024x1280");
  assert.equal(styleRatioOfSize(style.size), "4:5");
  assert.equal(styleSizeForRatio("4:5", "1024x1536"), "1024x1280");
  assert.equal(gptImageSizeProblem("1024x1280"), null);
  assert.ok(STYLE_ASPECT_RATIOS.includes("4:5"));
});

test("the subscription image lane and the pixel-size lanes offer every ratio, 4:5 among them", () => {
  assert.deepEqual(ui.styleRatioChoices(stateOf(OAUTH)), [...STYLE_ASPECT_RATIOS]);
  assert.deepEqual(ui.styleRatioChoices(stateOf({ provider: "api", imageModel: "gpt-5.6-luna", resolved: "1024x1024" })), [...STYLE_ASPECT_RATIOS]);
  assert.deepEqual(ui.styleRatioChoices(stateOf({ provider: "gemini-api", imageModel: "nano-banana-2", resolved: "1024x1024" })), [...STYLE_ASPECT_RATIOS]);
});

test("a lane whose own ratio list has no 4:5 does not offer it; the ratios it had before stay", () => {
  assert.deepEqual(ui.styleRatioChoices(stateOf(GROK)), without("4:5"));
  assert.deepEqual(ui.styleRatioChoices(stateOf({ ...GROK, provider: "grok-api" })), without("4:5"));
  assert.deepEqual(ui.styleRatioChoices(stateOf({ provider: "fal", imageModel: "seedream-5-5", resolved: "fal:1:1:1K" })), without("4:5"));
  assert.deepEqual(ui.styleRatioChoices(stateOf({ provider: "kie", imageModel: "gpt-image-2-5-sunburst-text-to-image", resolved: "kie-sunburst:1:1:1K" })), without("4:5"));
});

test("KIE offers 4:5 where the model's table takes it, and leaves it out at 2K where it does not; fal's one model (the KIE table) has none", () => {
  assert.deepEqual(ui.styleRatioChoices(stateOf({ provider: "fal", imageModel: "seedream-5-5", resolved: "fal:1:1:1K" })), without("4:5"));
  assert.deepEqual(ui.styleRatioChoices(stateOf({ provider: "kie", imageModel: "gpt-image-2-text-to-image", resolved: "kie:1:1:1K" })), [...STYLE_ASPECT_RATIOS]);
  assert.deepEqual(ui.styleRatioChoices(stateOf({ provider: "kie", imageModel: "gpt-image-2-text-to-image", resolved: "kie:1:1:2K" })), without("4:5"));
});

test("no lane or model loses a ratio it offered before 4:5 was listed", () => {
  const sizes: Record<string, string[]> = {
    grok: ["grok:1:1:1k", "grok:auto:2k"], "grok-api": ["grok:1:1:1k"], fal: ["fal:1:1:1K", "fal:1:1:2K"],
    kie: ["kie:1:1:1K", "kie:1:1:2K", "kie:1:1:4K", "kie-sunburst:1:1:1K", "kie-sunburst:1:1:2K", "kie:auto:1K"],
  };
  for (const lane of REGISTRY) {
    for (const model of lane.models) {
      if (model.kind !== "image") continue;
      for (const resolved of sizes[lane.id] ?? ["1024x1024"]) {
        if (lane.id === "kie" && resolved.startsWith("kie-sunburst:") !== model.id.includes("sunburst")) continue;
        const offered = ui.styleRatioChoices(stateOf({ provider: lane.id, imageModel: model.id, resolved }));
        for (const ratio of without("4:5")) assert.ok(offered.includes(ratio), `${lane.id} ${model.id} ${resolved} keeps ${ratio}`);
      }
    }
  }
});

test("a pick or a look's ratio the lane does not offer becomes the closest one it does", () => {
  const grok = ui.styleRatioChoices(stateOf(GROK)) as readonly (typeof STYLE_ASPECT_RATIOS)[number][];
  assert.equal(closestStyleRatio("4:5", grok), "3:4");
  assert.equal(closestStyleRatio("16:9", grok), "16:9", "an offered ratio is kept");
  assert.equal(closestStyleRatio("4:5", []), "4:5", "nothing to choose from changes nothing");
});

test("a styles run sends 1024x1280 on the subscription lane and never 4:5 to Grok", () => {
  const style = look("4:5");
  assert.equal(ui.buildRequest(style, [], "4:5", stateOf(OAUTH)).size, "1024x1280");
  const sent = ui.buildRequest(style, [], "4:5", stateOf(GROK));
  assert.equal(sent.size, "grok:3:4:2k", "the tier is kept, the ratio is the closest one xAI takes");
  assert.deepEqual(mapSizeToGrokImageParams(sent.size), { aspect_ratio: "3:4", resolution: "2k" });
  // What the server would have done with the ratio as picked: no 4:5 on the wire, the choice silently left to Grok.
  assert.deepEqual(mapSizeToGrokImageParams("grok:4:5:2k"), { aspect_ratio: "auto", resolution: "2k" });
  assert.equal(ui.buildRequest(style, [], "16:9", stateOf(GROK)).size, "grok:16:9:2k", "a ratio Grok takes goes as picked");
});
