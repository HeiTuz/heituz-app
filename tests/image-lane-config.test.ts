import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readImageLaneConfig } from "../lib/imageLaneConfig.ts";

describe("imageLane switches", () => {
  it("grokB64 is off unless the env or config.json turns it on, env first", () => {
    assert.equal(readImageLaneConfig({}, {}).grokB64, false);
    assert.equal(readImageLaneConfig({}, { imageLane: { grokB64: true } }).grokB64, true);
    assert.equal(readImageLaneConfig({ IMGGEN2_IMAGE_LANE_GROK_B64: "1" }, {}).grokB64, true);
    assert.equal(readImageLaneConfig({ IMGGEN2_IMAGE_LANE_GROK_B64: "0" }, { imageLane: { grokB64: true } }).grokB64, false);
    assert.equal(readImageLaneConfig({ IMGGEN2_IMAGE_LANE_GROK_B64: "" }, { imageLane: { grokB64: true } }).grokB64, true);
    assert.equal(readImageLaneConfig({}, { imageLane: null }).grokB64, false);
  });

  it("outputCompression is off unless the env or config.json turns it on, env first", () => {
    assert.equal(readImageLaneConfig({}, {}).outputCompression, false);
    assert.equal(readImageLaneConfig({}, { imageLane: { outputCompression: true } }).outputCompression, true);
    assert.equal(readImageLaneConfig({ IMGGEN2_IMAGE_LANE_OUTPUT_COMPRESSION: "1" }, {}).outputCompression, true);
    assert.equal(readImageLaneConfig({ IMGGEN2_IMAGE_LANE_OUTPUT_COMPRESSION: "0" }, { imageLane: { outputCompression: true } }).outputCompression, false);
  });

  it("maskField is guide unless the env or config.json says native, env first; other values stay guide", () => {
    assert.equal(readImageLaneConfig({}, {}).maskField, "guide");
    assert.equal(readImageLaneConfig({}, { imageLane: { maskField: "native" } }).maskField, "native");
    assert.equal(readImageLaneConfig({ IMGGEN2_IMAGE_LANE_MASK_FIELD: "native" }, {}).maskField, "native");
    assert.equal(readImageLaneConfig({ IMGGEN2_IMAGE_LANE_MASK_FIELD: "guide" }, { imageLane: { maskField: "native" } }).maskField, "guide");
    assert.equal(readImageLaneConfig({ IMGGEN2_IMAGE_LANE_MASK_FIELD: "" }, { imageLane: { maskField: "native" } }).maskField, "native");
    assert.equal(readImageLaneConfig({}, { imageLane: { maskField: "sideways" } }).maskField, "guide");
    assert.equal(readImageLaneConfig({}, { imageLane: { maskField: true } }).maskField, "guide");
  });

  it("partialImages is 0 unless the env or config.json sets 1-3, env first; junk is 0 and more than 3 is 3", () => {
    assert.equal(readImageLaneConfig({}, {}).partialImages, 0);
    assert.equal(readImageLaneConfig({}, { imageLane: { partialImages: 2 } }).partialImages, 2);
    assert.equal(readImageLaneConfig({ IMGGEN2_IMAGE_LANE_PARTIAL_IMAGES: "1" }, {}).partialImages, 1);
    assert.equal(readImageLaneConfig({ IMGGEN2_IMAGE_LANE_PARTIAL_IMAGES: "0" }, { imageLane: { partialImages: 2 } }).partialImages, 0);
    assert.equal(readImageLaneConfig({ IMGGEN2_IMAGE_LANE_PARTIAL_IMAGES: "" }, { imageLane: { partialImages: 3 } }).partialImages, 3);
    assert.equal(readImageLaneConfig({}, { imageLane: { partialImages: 9 } }).partialImages, 3);
    for (const junk of [-1, "many", true, null, 0.4]) assert.equal(readImageLaneConfig({}, { imageLane: { partialImages: junk } }).partialImages, 0, String(junk));
  });
  it("batchN is off unless the env or config.json turns it on, env first", () => {
    assert.equal(readImageLaneConfig({}, {}).batchN, false);
    assert.equal(readImageLaneConfig({}, { imageLane: { batchN: true } }).batchN, true);
    assert.equal(readImageLaneConfig({ IMGGEN2_IMAGE_LANE_BATCH_N: "1" }, {}).batchN, true);
    assert.equal(readImageLaneConfig({ IMGGEN2_IMAGE_LANE_BATCH_N: "0" }, { imageLane: { batchN: true } }).batchN, false);
    assert.equal(readImageLaneConfig({ IMGGEN2_IMAGE_LANE_BATCH_N: "" }, { imageLane: { batchN: true } }).batchN, true);
  });
});
