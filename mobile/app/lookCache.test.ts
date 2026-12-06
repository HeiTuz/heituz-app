import assert from "node:assert/strict";
import { test } from "node:test";
import { LOOK_IDS, type LookId } from "../modules/render/color/lookCatalog";
import { createLookCache } from "./lookCache";

function harness() {
  const events: string[] = [];
  const gates = new Map<LookId, () => void>();
  let made = 0;
  const cache = createLookCache<{ id: LookId; n: number }>({
    load: (id) => new Promise<Uint8Array>((resolve) => {
      const done = () => resolve(Uint8Array.of(LOOK_IDS.indexOf(id)));
      if (gates.has(id)) gates.set(id, done); else done();
    }),
    make: (table) => ({ id: LOOK_IDS[table[0]], n: (made += 1) }),
    dispose: (image) => events.push(`dispose#${image.n}`),
  });
  return { cache, events, gates };
}

test("같은 룩은 한 번만 만들고, 다른 룩을 부르면 앞의 이미지를 놓는다", async () => {
  const { cache, events } = harness();
  const used: number[] = [];
  await cache.use("film", (image) => used.push(image.n));
  await cache.use("film", (image) => used.push(image.n));
  assert.deepEqual(used, [1, 1]);
  assert.equal(cache.held(), "film");
  await cache.use("matte", (image) => used.push(image.n));
  assert.deepEqual(events, ["dispose#1"]);
  assert.equal(cache.held(), "matte");
});

test("release는 보관 이미지를 놓고, 다음 호출은 새로 만든다", async () => {
  const { cache, events } = harness();
  await cache.use("film", () => 0);
  cache.release();
  cache.release();
  assert.deepEqual(events, ["dispose#1"]);
  assert.equal(cache.held(), null);
  assert.equal(await cache.use("film", (image) => image.n), 2);
});

test("표를 읽는 동안 편집기가 닫히면 이미지를 보관하지 않고 쓴 즉시 놓는다", async () => {
  const { cache, events, gates } = harness();
  gates.set("dew", () => undefined);
  const pending = cache.use("dew", (image) => image.n);
  cache.release();
  gates.get("dew")?.();
  assert.equal(await pending, 1);
  assert.deepEqual(events, ["dispose#1"]);
  assert.equal(cache.held(), null);
});

test("두 렌더가 서로 다른 룩을 동시에 불러도 쓰는 도중 이미지가 놓이지 않고 하나만 남는다", async () => {
  const { cache, events, gates } = harness();
  gates.set("clear", () => undefined);
  gates.set("peach", () => undefined);
  const seen: string[] = [];
  const a = cache.use("clear", (image) => { seen.push(`a${image.n}`); assert.ok(!events.includes(`dispose#${image.n}`)); });
  const b = cache.use("peach", (image) => { seen.push(`b${image.n}`); assert.ok(!events.includes(`dispose#${image.n}`)); });
  gates.get("peach")?.();
  gates.get("clear")?.();
  await Promise.all([a, b]);
  assert.equal(seen.length, 2);
  assert.equal(events.length, 1, "먼저 쓴 쪽 하나만 놓였다");
  assert.ok(cache.held() === "clear" || cache.held() === "peach");
});

test("이미지를 만들지 못하면 던지고 아무것도 보관하지 않는다", async () => {
  const cache = createLookCache<object>({ load: async () => new Uint8Array(1), make: () => null, dispose: () => undefined });
  await assert.rejects(cache.use("film", () => 0), /룩 이미지/);
  assert.equal(cache.held(), null);
});

test("release는 바깥 캐시(clear)도 비운다", async () => {
  let cleared = 0;
  const cache = createLookCache<object>({ load: async () => new Uint8Array(1), make: () => ({}), dispose: () => undefined, clear: () => { cleared += 1; } });
  await cache.use("film", () => 0);
  cache.release();
  assert.equal(cleared, 1);
});
