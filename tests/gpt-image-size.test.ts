import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  GPT_IMAGE_MAX_EDGE, GPT_IMAGE_MAX_PIXELS, GPT_IMAGE_MAX_RATIO, GPT_IMAGE_MIN_PIXELS, GPT_IMAGE_SIDE_STEP, gptImageSizeProblem,
} from "../lib/gptImageSize.ts";
import { readFileSync } from "node:fs";

// The create form imports the i18n runtime, which needs a bundler (import.meta.env), so its limits are read from the source.
const formSource = readFileSync(new URL("../ui/src/lib/size.ts", import.meta.url), "utf8");
const formConstant = (name: string) => Number(new RegExp(`export const ${name} = ([\\d_]+);`).exec(formSource)![1]!.replaceAll("_", ""));

describe("gptImageSizeProblem", () => {
  it("passes every size the create form offers, and auto", () => {
    const presets = [...formSource.matchAll(/\{ value: "(\d+x\d+)", label: /g)].map((match) => match[1]!);
    assert.equal(presets.length, 13);
    assert.ok(presets.includes("1024x1280"), "4:5");
    for (const size of [...presets, "auto", "AUTO"]) assert.equal(gptImageSizeProblem(size), null, size);
  });

  it("keeps the same limits as the create form's custom size input", () => {
    assert.deepEqual(
      [GPT_IMAGE_SIDE_STEP, GPT_IMAGE_MAX_EDGE, GPT_IMAGE_MIN_PIXELS, GPT_IMAGE_MAX_PIXELS, GPT_IMAGE_MAX_RATIO],
      ["IMAGE_SIZE_STEP", "IMAGE_SIZE_MAX_EDGE", "IMAGE_SIZE_MIN_PIXELS", "IMAGE_SIZE_MAX_PIXELS", "IMAGE_SIZE_MAX_RATIO"].map(formConstant),
    );
  });

  it("refuses a side that is not a multiple of 16, naming it", () => {
    assert.match(gptImageSizeProblem("1000x1000")!, /multiples of 16/);
    assert.match(gptImageSizeProblem("1024x1030")!, /multiples of 16/);
  });

  it("refuses an oversized edge, too many or too few pixels, and an extreme ratio", () => {
    assert.match(gptImageSizeProblem("3856x1024")!, /3840px/);
    assert.match(gptImageSizeProblem("3840x2176")!, /pixels in total/, "3840x2160 is the largest area");
    assert.match(gptImageSizeProblem("512x512")!, /pixels in total/);
    assert.match(gptImageSizeProblem("3840x1056")!, /aspect ratio/);
    assert.equal(gptImageSizeProblem("3840x1280"), null, "3:1 is allowed");
    assert.equal(gptImageSizeProblem("1280x3840"), null);
  });

  it("refuses text that is not a size, and lets an absent size through to the default", () => {
    assert.match(gptImageSizeProblem("huge")!, /WIDTHxHEIGHT/);
    assert.match(gptImageSizeProblem("0x0")!, /multiples of 16/);
    for (const absent of [undefined, null, "", "  "]) assert.equal(gptImageSizeProblem(absent), null);
  });

  it("checks the size as sent: padding around an otherwise valid size is refused, not trimmed", () => {
    for (const padded of [" 1024x1024", "1024x1024 ", " auto "]) assert.match(gptImageSizeProblem(padded)!, /WIDTHxHEIGHT/, JSON.stringify(padded));
  });
});
