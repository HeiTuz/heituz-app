// Live matrix fixture generator.
// Builds the fixed inputs the matrix rows reference by name, locally and at cost 0: colour tiles,
// size tiles, an edit source and mask, and long prompts. Everything derives from one seed, so a rerun
// writes identical bytes. Sizes are judged by base64 length, the unit the app's
// IMGGEN2_MAX_REF_B64_BYTES limit measures. Output goes under output/ (git-ignored) and is never committed.
// Usage: node scripts/live-check/makeFixtures.mjs [--out <dir under output/>] [--seed <0..2^32-1>]
// --out is resolved against the repository root (not the current directory) and must be a folder inside output/.
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import sharp from 'sharp';

export const SEED = 20261014;
export const TILE_COUNT = 16;
export const TILE_SIZE = 512;
export const EDIT_SIZE = 1024;
export const MASK_RADIUS = 256;
export const MIB = 1024 * 1024;
// Target base64 length in MiB per size tile (4.1): just under the 7 MiB default cap, then the probe-server steps.
export const HEAVY_TARGETS = { 'heavy-7m.png': 6.9, 'heavy-12m.png': 11.5, 'heavy-20m.png': 19.5 };
export const PROMPT_LENGTHS = [4000, 16000, 32000];
export const PROMPT_TAIL = 'The mug must be bright red.';
const PROMPT_FILLER = ['The scene is described in plain neutral terms.', 'A single object rests on a flat surface.', 'The lighting is even and the framing is simple.', 'Nothing in the frame is moving.', 'The background stays clean and quiet.'];
const DEFAULT_OUT = 'output/live-check/matrix-20261014/fixtures';
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export const base64Length = (bytes) => Math.ceil(bytes / 3) * 4;
export const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

export function assertBase64Within(name, actual, target, tolerance = 0.01) {
  if (Math.abs(actual / target - 1) > tolerance) throw Error(`FIXTURE_BASE64_LENGTH_OUT_OF_RANGE: ${name} base64 ${actual} vs target ${target} (±${tolerance * 100}%)`);
}

export function resolveOutDir(out = DEFAULT_OUT, root = repoRoot) {
  const dir = path.resolve(root, out);
  const rel = path.relative(path.join(root, 'output'), dir);
  if (rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) throw Error('FIXTURES_OUT_OUTSIDE_OUTPUT');
  return dir;
}

// Seeded generator (mulberry32). next() gives a float in [0,1), next32() a uint32.
export function makeRng(seed) {
  let a = seed >>> 0;
  const next32 = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  };
  return { next32, next: () => next32() / 4294967296 };
}

export function hsvToRgb(hue, s, v) {
  const f = (n) => { const k = (n + hue / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); };
  return [f(5), f(3), f(1)].map((c) => Math.round(c * 255));
}

// --- raw pixel drawing: an image is { data, width, height, channels } ---
const newImage = (width, height, channels) => ({ data: new Uint8Array(width * height * channels), width, height, channels });

function fillRect(img, x, y, w, h, color) {
  const x0 = Math.max(0, Math.round(x)); const x1 = Math.min(img.width, Math.round(x + w));
  const y0 = Math.max(0, Math.round(y)); const y1 = Math.min(img.height, Math.round(y + h));
  for (let py = y0; py < y1; py += 1) {
    for (let px = x0; px < x1; px += 1) img.data.set(color, (py * img.width + px) * img.channels);
  }
}

// Seven-segment digits drawn as rectangles: readable without any font on the machine.
const SEGMENTS = { 0: 'abcdef', 1: 'bc', 2: 'abdeg', 3: 'abcdg', 4: 'bcfg', 5: 'acdfg', 6: 'acdefg', 7: 'abc', 8: 'abcdefg', 9: 'abcdfg' };

function drawDigit(img, digit, x, y, w, h, t, color) {
  const rects = {
    a: [x, y, w, t], d: [x, y + h - t, w, t], g: [x, y + (h - t) / 2, w, t],
    f: [x, y, t, h / 2], e: [x, y + h / 2, t, h / 2], b: [x + w - t, y, t, h / 2], c: [x + w - t, y + h / 2, t, h / 2],
  };
  for (const seg of SEGMENTS[digit]) fillRect(img, ...rects[seg], color);
}

// Draws `n` centred on (cx, cy). Returns the bounding box so callers can put a plate behind it.
export function numberBox(n, cx, cy, h) {
  const text = String(n); const w = Math.round(h * 0.55); const gap = Math.round(h * 0.2);
  const total = text.length * w + (text.length - 1) * gap;
  return { text, w, gap, h, t: Math.round(h * 0.16), x: Math.round(cx - total / 2), y: Math.round(cy - h / 2), total };
}

export function drawNumber(img, box, color) {
  [...box.text].forEach((d, i) => drawDigit(img, Number(d), box.x + i * (box.w + box.gap), box.y, box.w, box.h, box.t, color));
}

const toPng = (img, options = {}) => sharp(img.data, { raw: { width: img.width, height: img.height, channels: img.channels } }).png(options).toBuffer();

// --- fixtures ---
export function tileHue(index) { return (index - 1) * 22.5; }

async function makeTile(index) {
  const img = newImage(TILE_SIZE, TILE_SIZE, 3);
  const bg = hsvToRgb(tileHue(index), 0.95, 0.92);
  fillRect(img, 0, 0, TILE_SIZE, TILE_SIZE, bg);
  const luma = 0.2126 * bg[0] + 0.7152 * bg[1] + 0.0722 * bg[2];
  drawNumber(img, numberBox(index, TILE_SIZE / 2, TILE_SIZE / 2, 280), luma > 150 ? [0, 0, 0] : [255, 255, 255]);
  return { buffer: await toPng(img), meta: { kind: 'tile', hue: tileHue(index), rgb: bg, width: TILE_SIZE, height: TILE_SIZE } };
}

function noiseImage(side, rng) {
  const img = newImage(side, side, 3);
  const view = new DataView(img.data.buffer);
  const words = img.data.length >> 2;
  for (let i = 0; i < words; i += 1) view.setUint32(i * 4, rng.next32(), true);
  for (let i = words * 4; i < img.data.length; i += 1) img.data[i] = rng.next32() & 255;
  return img;
}

// Noise defeats compression, so the PNG size tracks the pixel count; side is corrected until base64 is within 0.5%.
async function makeHeavy(name, targetMiB, seed) {
  const target = Math.round(targetMiB * MIB);
  let side = Math.floor(Math.sqrt((target * 3) / 4 / 3));
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const img = noiseImage(side, makeRng(seed));
    const box = numberBox(Number(/heavy-(\d+)m/.exec(name)?.[1] ?? 0), side / 2, side / 2, side / 3);
    fillRect(img, box.x - box.t * 2, box.y - box.t * 2, box.total + box.t * 4, box.h + box.t * 4, [0, 0, 0]);
    drawNumber(img, box, [255, 255, 255]);
    const buffer = await toPng(img, { compressionLevel: 0 });
    const b64 = base64Length(buffer.length);
    if (Math.abs(b64 / target - 1) <= 0.005 || attempt === 4) {
      assertBase64Within(name, b64, target);
      return { buffer, meta: { kind: 'size-tile', width: side, height: side, targetBase64: target, base64Length: b64 } };
    }
    side = Math.max(16, Math.round(side * Math.sqrt(target / b64)));
  }
  throw Error('unreachable');
}

function stillLifeSvg(rng) {
  const j = (n) => Math.round((rng.next() - 0.5) * 2 * n);
  const mx = 380 + j(20); const my = 420 + j(15);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${EDIT_SIZE}" height="${EDIT_SIZE}" viewBox="0 0 1024 1024">
<defs><linearGradient id="wall" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#e3d8c3"/><stop offset="1" stop-color="#bfae92"/></linearGradient>
<linearGradient id="table" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8a6a45"/><stop offset="1" stop-color="#5e4529"/></linearGradient></defs>
<rect width="1024" height="1024" fill="url(#wall)"/><rect y="680" width="1024" height="344" fill="url(#table)"/>
<ellipse cx="${mx + 125}" cy="${my + 270}" rx="190" ry="34" fill="#3b2a18"/>
<path d="M${mx + 245} ${my + 70} q90 10 90 90 q0 80 -90 90" fill="none" stroke="#2f6fb0" stroke-width="34"/>
<rect x="${mx}" y="${my}" width="250" height="270" rx="26" fill="#2f6fb0"/><rect x="${mx + 24}" y="${my + 20}" width="34" height="230" rx="12" fill="#5b94d0"/>
<ellipse cx="${mx + 125}" cy="${my + 8}" rx="112" ry="20" fill="#1f4a7a"/>
<circle cx="${730 + j(20)}" cy="${640 + j(10)}" r="72" fill="#c0392b"/><circle cx="${708 + j(20)}" cy="${615 + j(10)}" r="18" fill="#e67e73"/>
<path d="M730 570 q12 -38 44 -44" fill="none" stroke="#3d6b2c" stroke-width="10"/></svg>`;
}

async function makePhoto(seed) {
  const rng = makeRng(seed);
  const { data, info } = await sharp(Buffer.from(stillLifeSvg(rng))).flatten({ background: '#ffffff' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  for (let i = 0; i < data.length; i += 1) data[i] = Math.max(0, Math.min(255, data[i] + (rng.next32() % 7) - 3));
  const buffer = await sharp(data, { raw: { width: info.width, height: info.height, channels: 3 } }).jpeg({ quality: 92, chromaSubsampling: '4:4:4' }).toBuffer();
  return { buffer, meta: { kind: 'edit-source', width: info.width, height: info.height, opaque: true } };
}

// Binary alpha (0 inside the centre circle, 255 outside): the edit area is exactly the circle.
async function makeMask() {
  const img = newImage(EDIT_SIZE, EDIT_SIZE, 4);
  const c = EDIT_SIZE / 2;
  for (let y = 0; y < EDIT_SIZE; y += 1) {
    for (let x = 0; x < EDIT_SIZE; x += 1) {
      const inside = (x + 0.5 - c) ** 2 + (y + 0.5 - c) ** 2 <= MASK_RADIUS ** 2;
      img.data[(y * EDIT_SIZE + x) * 4 + 3] = inside ? 0 : 255;
    }
  }
  return { buffer: await toPng(img), meta: { kind: 'mask', width: EDIT_SIZE, height: EDIT_SIZE, transparentRadius: MASK_RADIUS } };
}

// One neutral sentence of exactly `size` chars (size >= 5): 4-letter words, then one closing word of 4..8 letters.
const GAP_WORDS = { 4: 'calm', 5: 'quiet', 6: 'simple', 7: 'neutral', 8: 'constant' };
function gapSentence(size) {
  const words = [];
  let left = size;
  while (left > 9) { words.push(GAP_WORDS[4]); left -= 5; }
  words.push(GAP_WORDS[left - 1]);
  const text = `${words.join(' ')}.`;
  return text[0].toUpperCase() + text.slice(1);
}

// Exactly `length` characters: whole neutral sentences, one short neutral sentence for the remainder
// (no space padding, so whitespace normalisation cannot change the length), then PROMPT_TAIL as the only last sentence.
export function buildLongPrompt(length) {
  const room = length - PROMPT_TAIL.length - 1;
  const parts = [];
  let used = 0;
  const cost = (s) => s.length + (parts.length ? 1 : 0);
  for (let i = 0; used + cost(PROMPT_FILLER[i % PROMPT_FILLER.length]) <= room; i += 1) {
    const s = PROMPT_FILLER[i % PROMPT_FILLER.length];
    used += cost(s); parts.push(s);
  }
  const gap = () => room - used - (parts.length ? 1 : 0);
  while (parts.length && room - used > 0 && gap() < 5) { const s = parts.pop(); used -= s.length + (parts.length ? 1 : 0); }
  if (room - used > 0) parts.push(gapSentence(gap()));
  const text = `${parts.join(' ')} ${PROMPT_TAIL}`;
  if (text.length !== length) throw Error(`FIXTURE_PROMPT_LENGTH: ${text.length} vs ${length}`);
  return text;
}

function record(name, buffer, meta) {
  return { name, bytes: buffer.length, sha256: sha256(buffer), ...meta };
}

/** @param {{ outDir: string, seed?: number, heavyTargets?: Record<string, number> }} options */
export async function makeFixtures({ outDir, seed = SEED, heavyTargets = HEAVY_TARGETS } = {}) {
  if (!outDir) throw Error('FIXTURES_OUT_REQUIRED');
  mkdirSync(outDir, { recursive: true });
  const files = [];
  const put = (name, { buffer, meta }) => { writeFileSync(path.join(outDir, name), buffer); files.push(record(name, buffer, meta)); };
  for (let i = 1; i <= TILE_COUNT; i += 1) put(`tile-${String(i).padStart(2, '0')}.png`, await makeTile(i));
  for (const [i, [name, mib]] of Object.entries(heavyTargets).entries()) put(name, await makeHeavy(name, mib, seed + 1 + i));
  put('photo-src.jpg', await makePhoto(seed));
  put('mask-center.png', await makeMask());
  for (const length of PROMPT_LENGTHS) {
    const buffer = Buffer.from(buildLongPrompt(length), 'utf8');
    put(`prompt-${length}.txt`, { buffer, meta: { kind: 'prompt', chars: length, tail: PROMPT_TAIL } });
  }
  const manifest = { seed, createdBy: 'scripts/live-check/makeFixtures.mjs', files };
  writeFileSync(path.join(outDir, 'fixtures.manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

export function parseCliArgs(argv) {
  const opts = { out: DEFAULT_OUT, seed: SEED };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--out') opts.out = argv[++i];
    else if (argv[i] === '--seed') opts.seed = Number(argv[++i]);
    else throw Error(`unknown argument: ${argv[i]}`);
  }
  if (!Number.isInteger(opts.seed) || opts.seed < 0 || opts.seed >= 2 ** 32) throw Error('FIXTURES_SEED_RANGE');
  return opts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const opts = parseCliArgs(process.argv.slice(2));
  const outDir = resolveOutDir(opts.out);
  const manifest = await makeFixtures({ outDir, seed: opts.seed });
  console.log(`고정 입력 ${manifest.files.length}개를 ${outDir}에 만들었다(seed ${manifest.seed}).`);
  for (const f of manifest.files) console.log(`  ${f.name}  ${f.bytes}B  sha256 ${f.sha256.slice(0, 16)}`);
}
