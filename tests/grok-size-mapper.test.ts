import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mapSizeToGrokImageParams } from "../lib/grokSizeMapper.js";
import { imagePayload, imageEditPayload } from "../lib/grokImageCore.js";

describe("Grok size mapper", () => {
  it("maps HeiTuz presets to xAI aspect_ratio and resolution", () => {
    const cases: Array<[string, string, string]> = [
      ["1024x1024", "1:1", "1k"],
      ["1536x1024", "3:2", "1k"],
      ["1024x1536", "2:3", "1k"],
      ["1360x1024", "4:3", "1k"],
      ["1024x1360", "3:4", "1k"],
      ["1024x1280", "3:4", "1k"], // 4:5 in the form; xAI has no 4:5, so the closest ratio it takes
      ["1824x1024", "16:9", "1k"],
      ["1024x1824", "9:16", "1k"],
      ["2048x2048", "1:1", "2k"],
      ["2048x1152", "16:9", "2k"],
      ["1152x2048", "9:16", "2k"],
      ["3840x2160", "16:9", "2k"],
      ["2160x3840", "9:16", "2k"],
    ];

    for (const [size, aspect_ratio, resolution] of cases) {
      assert.deepEqual(mapSizeToGrokImageParams(size), { aspect_ratio, resolution });
    }
  });

  it("maps auto to xAI auto aspect without forcing resolution", () => {
    assert.deepEqual(mapSizeToGrokImageParams("auto"), { aspect_ratio: "auto" });
  });

  it("maps custom dimensions to the closest supported xAI aspect", () => {
    assert.deepEqual(mapSizeToGrokImageParams("2400x1024"), { aspect_ratio: "21:9", resolution: "2k" });
    assert.deepEqual(mapSizeToGrokImageParams("2560x1024"), { aspect_ratio: "5:2", resolution: "2k" });
    assert.deepEqual(mapSizeToGrokImageParams("900x1800"), { aspect_ratio: "1:2", resolution: "1k" });
    assert.deepEqual(mapSizeToGrokImageParams("1950x900"), { aspect_ratio: "19.5:9", resolution: "1k" });
  });

  it("passes through every valid xAI aspect in the picker's native format", () => {
    // xAI's documented aspect list; `auto` is covered above. Keeps the
    // accept-list honest when xAI adds or renames ratios.
    const ratios = ["1:1", "3:4", "4:3", "9:16", "16:9", "2:3", "3:2", "9:19.5",
      "19.5:9", "9:20", "20:9", "1:2", "2:1", "21:9", "5:2"];
    for (const ratio of ratios) {
      assert.deepEqual(mapSizeToGrokImageParams(`grok:${ratio}:1k`), { aspect_ratio: ratio, resolution: "1k" });
    }
    assert.deepEqual(mapSizeToGrokImageParams("grok:21:9:2k"), { aspect_ratio: "21:9", resolution: "2k" });
    assert.deepEqual(mapSizeToGrokImageParams("grok:3:2:1.5k"), { aspect_ratio: "3:2", resolution: "1.5k" });
  });

  it("sends supported quality only for Imagine 2.0 on generation and edits", () => {
    for (const quality of ["low", "medium", "auto", "high"]) {
      const expected = quality === "high" ? "auto" : quality;
      assert.equal(imagePayload("grok-imagine-image-2.0", "p", "grok:1:1:1.5k", quality).quality, expected);
      assert.equal(imageEditPayload("grok-imagine-image-2.0", "p", [{ b64: "abc" }], undefined, quality).quality, expected);
      assert.equal(imagePayload("grok-imagine-image", "p", undefined, quality).quality, undefined);
    }
    assert.equal(imagePayload("grok-imagine-image-2.0", "p", undefined).quality, undefined);
  });
});
