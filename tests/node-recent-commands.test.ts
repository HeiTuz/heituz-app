import assert from "node:assert/strict";
import { it, describe } from "node:test";
import {
  RECENT_COMMANDS_KEY,
  RECENT_COMMANDS_LIMIT,
  pushRecentCommand,
  readRecentCommandTypes,
  recordRecentCommandType,
} from "../ui/src/lib/nodeRecentCommands.ts";

const fakeStorage = () => {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    _map: map,
  };
};

describe("pushRecentCommand", () => {
  it("prepends, dedupes, truncates to limit", () => {
    assert.deepEqual(pushRecentCommand([], "image-generate"), ["image-generate"]);
    assert.deepEqual(pushRecentCommand(["a", "b", "c"], "b"), ["b", "a", "c"]);
    assert.deepEqual(
      pushRecentCommand(["a", "b", "c", "d", "e", "f"], "z"),
      ["z", "a", "b", "c", "d"],
    );
    assert.deepEqual(pushRecentCommand(["a", "b"], "a", 2), ["a", "b"]);
    assert.equal(RECENT_COMMANDS_LIMIT, 5);
  });
});

describe("recordRecentCommandType", () => {
  it("stores JSON under RECENT_COMMANDS_KEY in fake storage", () => {
    const store = fakeStorage();
    recordRecentCommandType("image-generate", store);
    recordRecentCommandType("text-input", store);
    recordRecentCommandType("image-generate", store);
    assert.deepEqual(JSON.parse(store._map.get(RECENT_COMMANDS_KEY)), ["image-generate", "text-input"]);
    assert.deepEqual(readRecentCommandTypes(store), ["image-generate", "text-input"]);
  });

  it("does not throw on broken JSON, getItem throwing, or setItem failing", () => {
    const broken = fakeStorage();
    broken._map.set(RECENT_COMMANDS_KEY, "{not json");
    assert.deepEqual(readRecentCommandTypes(broken), []);
    assert.deepEqual(recordRecentCommandType("x", broken), ["x"]);

    const badGet = { getItem() { throw new Error("boom"); }, setItem() {} };
    assert.deepEqual(readRecentCommandTypes(badGet), []);
    assert.deepEqual(recordRecentCommandType("x", badGet), ["x"]);

    const badSet = { getItem: () => null, setItem() { throw new Error("boom"); } };
    assert.deepEqual(recordRecentCommandType("x", badSet), ["x"]);

    const nonArray = fakeStorage();
    nonArray._map.set(RECENT_COMMANDS_KEY, '{"a":1}');
    assert.deepEqual(readRecentCommandTypes(nonArray), []);

    const mixed = fakeStorage();
    mixed._map.set(RECENT_COMMANDS_KEY, '["a", 3, "b", null, "c", "d", "e", "f"]');
    assert.deepEqual(readRecentCommandTypes(mixed), ["a", "b", "c", "d", "e"]);
  });

  it("key is namespaced under imggen2.", () => {
    assert.ok(RECENT_COMMANDS_KEY.startsWith("imggen2."));
    assert.equal(RECENT_COMMANDS_KEY, "imggen2.nodeStudio.recentCommands");
  });
});
