import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import {
  HEAVY_TARGETS, MIB, PROMPT_LENGTHS, PROMPT_TAIL, SEED, TILE_COUNT,
  assertBase64Within, base64Length, buildLongPrompt, makeFixtures, parseCliArgs, resolveOutDir, sha256, tileHue,
} from "../scripts/live-check/makeFixtures.mjs";

// The generator is local and offline: no server, no network. Files go to a throwaway directory.
const work = mkdtempSync(path.join(tmpdir(), "live-fixtures-"));
const dirOf = (name: string) => path.join(work, name);
const readOf = (dir: string, name: string) => readFileSync(path.join(dir, name));
const hueOf = ([r, g, b]: number[]) => {
  const max = Math.max(r, g, b); const d = max - Math.min(r, g, b);
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
};

describe("live matrix fixture generator (4.1, 9절 3번)", () => {
  let dir: string;
  let manifest: any;
  const entry = (name: string) => manifest.files.find((f: any) => f.name === name);

  before(async () => {
    dir = dirOf("full");
    manifest = await makeFixtures({ outDir: dir });
  });
  after(() => rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

  it("writes 16 colour tiles of 512x512 whose hues step by 22.5 degrees", async () => {
    for (let i = 1; i <= TILE_COUNT; i += 1) {
      const name = `tile-${String(i).padStart(2, "0")}.png`;
      const { data, info } = await sharp(readOf(dir, name)).raw().toBuffer({ resolveWithObject: true });
      assert.deepEqual([info.width, info.height], [512, 512], name);
      const corner = [data[0], data[1], data[2]];
      const diff = Math.abs(hueOf(corner) - tileHue(i));
      assert.ok(Math.min(diff, 360 - diff) < 1, `${name} hue ${hueOf(corner)} vs ${tileHue(i)}`);
    }
    assert.equal(tileHue(2) - tileHue(1), 22.5);
  });

  it("puts every size tile within 1% of its base64 target and records it", async () => {
    for (const [name, mib] of Object.entries(HEAVY_TARGETS)) {
      const file = readOf(dir, name);
      const b64 = base64Length(file.length);
      assert.equal(file.toString("base64").length, b64, `${name} base64 length formula`);
      assert.ok(Math.abs(b64 / Math.round(mib * MIB) - 1) <= 0.01, `${name}: ${b64}`);
      assert.equal((await sharp(file).metadata()).format, "png");
      assert.equal(entry(name).base64Length, b64);
      assert.equal(entry(name).targetBase64, Math.round(mib * MIB));
    }
    assert.ok(base64Length(readOf(dir, "heavy-7m.png").length) < 7 * MIB, "7m stays under the 7 MiB default cap");
  });

  it("makes an opaque 1024x1024 jpeg source and a mask that is transparent only in the centre circle", async () => {
    const photo = await sharp(readOf(dir, "photo-src.jpg")).metadata();
    assert.deepEqual([photo.format, photo.width, photo.height, photo.hasAlpha], ["jpeg", 1024, 1024, false]);
    const { data, info } = await sharp(readOf(dir, "mask-center.png")).raw().toBuffer({ resolveWithObject: true });
    assert.deepEqual([info.width, info.height, info.channels], [1024, 1024, 4]);
    const alphaAt = (x: number, y: number) => data[(y * 1024 + x) * 4 + 3];
    assert.equal(alphaAt(512, 512), 0);
    assert.equal(alphaAt(512 + 250, 512), 0);
    assert.equal(alphaAt(512 + 262, 512), 255);
    for (const [x, y] of [[0, 0], [1023, 0], [0, 1023], [1023, 1023]]) assert.equal(alphaAt(x!, y!), 255);
    let clear = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] === 0) clear += 1;
    assert.ok(Math.abs(clear / (1024 * 1024) - (Math.PI * 256 ** 2) / 1024 ** 2) < 0.002);
  });

  it("writes prompts of exactly 4000, 16000 and 32000 characters ending in the one tail sentence", () => {
    for (const length of PROMPT_LENGTHS) {
      const text = readOf(dir, `prompt-${length}.txt`).toString("utf8");
      assert.equal(text.length, length);
      assert.ok(text.endsWith(` ${PROMPT_TAIL}`));
      assert.equal(text.split(PROMPT_TAIL).length - 1, 1, "tail sentence appears once");
      assert.doesNotMatch(text.slice(0, -PROMPT_TAIL.length), /\b(?:red|mug)\b/i);
      assert.doesNotMatch(text, /\s{2,}/, "no padding whitespace that normalisation could collapse");
    }
    assert.equal(buildLongPrompt(4000), readOf(dir, "prompt-4000.txt").toString("utf8"));
  });

  it("hits the exact length for every short length, without padding or a second tail", () => {
    for (let length = 60; length <= 400; length += 1) {
      const text = buildLongPrompt(length);
      assert.equal(text.length, length, `length ${length}`);
      assert.doesNotMatch(text, /\s{2,}|^\s|\s$/, `whitespace at ${length}`);
      assert.ok(text.endsWith(` ${PROMPT_TAIL}`) && text.split(PROMPT_TAIL).length === 2, `tail at ${length}`);
    }
  });

  it("records name, size and sha256 for every file, matching the bytes on disk", () => {
    assert.equal(manifest.seed, SEED);
    assert.equal(manifest.files.length, TILE_COUNT + Object.keys(HEAVY_TARGETS).length + 2 + PROMPT_LENGTHS.length);
    for (const f of manifest.files) {
      const bytes = readOf(dir, f.name);
      assert.equal(f.bytes, bytes.length, f.name);
      assert.equal(f.sha256, sha256(bytes), f.name);
    }
    assert.deepEqual(JSON.parse(readOf(dir, "fixtures.manifest.json").toString("utf8")), manifest);
  });

  it("is reproducible for one seed and changes with another (small size tiles to stay quick)", async () => {
    const small = { "heavy-7m.png": 0.2 };
    const [a, b, c] = [
      await makeFixtures({ outDir: dirOf("a"), heavyTargets: small }),
      await makeFixtures({ outDir: dirOf("b"), heavyTargets: small }),
      await makeFixtures({ outDir: dirOf("c"), heavyTargets: small, seed: SEED + 1 }),
    ];
    assert.deepEqual(a.files.map((f: any) => f.sha256), b.files.map((f: any) => f.sha256));
    const hash = (m: any, n: string) => m.files.find((f: any) => f.name === n).sha256;
    for (const name of ["heavy-7m.png", "photo-src.jpg"]) assert.notEqual(hash(a, name), hash(c, name), name);
    assert.equal(hash(a, "tile-03.png"), hash(c, "tile-03.png"), "tiles carry no randomness");
  });

  it("fails when base64 length misses its target and keeps output under output/", () => {
    assert.doesNotThrow(() => assertBase64Within("x", 1_000_000, 1_009_000));
    assert.throws(() => assertBase64Within("x", 1_000_000, 1_011_000), /FIXTURE_BASE64_LENGTH_OUT_OF_RANGE/);
    assert.throws(() => resolveOutDir("/etc/fixtures"), /FIXTURES_OUT_OUTSIDE_OUTPUT/);
    assert.throws(() => resolveOutDir("output/../src"), /FIXTURES_OUT_OUTSIDE_OUTPUT/);
    assert.throws(() => resolveOutDir("output"), /FIXTURES_OUT_OUTSIDE_OUTPUT/, "output/ itself is not a fixtures folder");
    assert.throws(() => resolveOutDir("output/.."), /FIXTURES_OUT_OUTSIDE_OUTPUT/);
    assert.match(resolveOutDir("output/..foo"), /output\/\.\.foo$/, "a folder named ..foo is a normal name");
    assert.match(resolveOutDir(), /output\/live-check\/matrix-20261014\/fixtures$/);
    assert.match(resolveOutDir("output/live-check/other"), /output\/live-check\/other$/);
  });

  it("accepts a seed from 0 to 2^32-1 only, so two seeds never fold into the same bytes", () => {
    assert.equal(parseCliArgs(["--seed", "0"]).seed, 0);
    assert.equal(parseCliArgs(["--seed", String(2 ** 32 - 1)]).seed, 2 ** 32 - 1);
    for (const bad of ["-1", String(2 ** 32), "1.5", "abc"]) assert.throws(() => parseCliArgs(["--seed", bad]), /FIXTURES_SEED_RANGE/, bad);
  });
});
