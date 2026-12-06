import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { styleCandidates, styleInputPrefix } from "../ui/src/lib/styleCandidateKey.ts";
import type { GenerateItem } from "../ui/src/types.ts";

describe("Styles candidate history identity", () => {
  it("uses the full ordered reference input, selected look, and prompt, but not a generation attempt", async () => {
    const first = await styleInputPrefix(["photo-a", "companion-b"], "feed:portrait", "portrait prompt");
    assert.equal(first, await styleInputPrefix(["photo-a", "companion-b"], "feed:portrait", "portrait prompt"));
    assert.notEqual(first, await styleInputPrefix(["companion-b", "photo-a"], "feed:portrait", "portrait prompt"));
    assert.notEqual(first, await styleInputPrefix(["photo-a"], "feed:portrait", "portrait prompt"));
    assert.notEqual(first, await styleInputPrefix(["photo-a", "companion-b"], "feed:other", "portrait prompt"));
    assert.match(first, /^sty_[a-f0-9]{32}_$/);
  });

  it("restores only saved candidates for that input in newest-first order, without duplicating live history", () => {
    const item = (filename: string | null, requestId: string, createdAt: number): GenerateItem =>
      ({ image: `/generated/${filename}`, filename, requestId, createdAt });
    const prefix = "sty_123_";
    assert.deepEqual(styleCandidates([
      item("second.png", `${prefix}attempt-b`, 20),
      item("other-input.png", "sty_other_attempt", 30),
      item("first.png", `${prefix}attempt-a`, 10),
      item("second.png", `${prefix}attempt-b`, 20),
      item(null, `${prefix}attempt-unsaved`, 40),
    ], prefix).map((candidate) => candidate.filename), ["second.png", "first.png"]);
  });
});
