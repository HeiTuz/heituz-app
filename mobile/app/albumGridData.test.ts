import assert from "node:assert/strict";
import test from "node:test";
import { gridListData, limitedAccessHint } from "./albumLiveFormat";

test("gridListData withholds rows until cell size and header height are known", () => {
  const photos = [{ id: "a" }];
  assert.deepEqual(gridListData(0, 10, photos), []);
  assert.deepEqual(gridListData(100, null, photos), []);
  assert.equal(gridListData(100, 0, photos), photos);
  assert.ok(limitedAccessHint.length > 0);
});
