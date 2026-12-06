import assert from "node:assert/strict";
import { it } from "node:test";
import { placeCanvasAddButton } from "../ui/src/lib/toolbarClamp.ts";

it("keeps the add button eight pixels below the estimate bar without moving its right-hand column", () => {
  const raw = { left: 1126, top: 64, width: 36, height: 36 };
  const bounds = { left: 68, top: 8, right: 1170, bottom: 892 };
  for (const bottom of [60, 75, 106.5, 142]) {
    const bar = { left: 598, top: 12, right: 1166, bottom };
    assert.deepEqual(placeCanvasAddButton(raw, bounds, [bar]), { left: 1126, top: bottom + 8 });
  }
  const distantBar = { left: 598, top: 12, right: 1060, bottom: 142 };
  assert.deepEqual(placeCanvasAddButton(raw, bounds, [distantBar]), { left: raw.left, top: raw.top });
  assert.deepEqual(placeCanvasAddButton(raw, bounds, []), { left: raw.left, top: raw.top });
});
