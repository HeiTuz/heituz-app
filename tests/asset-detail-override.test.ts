import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { overrideOutlived } from "../ui/src/lib/assetDetailOverride.ts";

const asset = { id: "a1" };

describe("asset detail override (an asset another screen asked for)", () => {
  it("is kept while it is the current asset and has not been deleted", () => {
    assert.equal(overrideOutlived(asset, "a1", null), false);
    assert.equal(overrideOutlived(asset, "a1", "other"), false);
  });

  it("is dropped once that asset is deleted, so the viewer stops showing it", () => {
    assert.equal(overrideOutlived(asset, "a1", "a1"), true);
  });

  it("is dropped once another asset becomes current", () => {
    assert.equal(overrideOutlived(asset, "b2", null), true);
  });

  it("nothing to drop without an override or before a selection exists", () => {
    assert.equal(overrideOutlived(null, "a1", "a1"), false);
    assert.equal(overrideOutlived(asset, null, null), false);
  });

  it("a successful delete records the id, and the shelf tab clears its override from it", () => {
    const store = readFileSync("ui/src/store/storeAssetsImpl.ts", "utf8");
    const hook = readFileSync("ui/src/components/assets/useAssetsWorkspaceState.ts", "utf8");
    assert.match(store, /lastDeletedAssetId: id/);
    assert.match(hook, /overrideOutlived\(detailAssetOverride, selectedAssetId, lastDeletedAssetId\)/);
  });
});
