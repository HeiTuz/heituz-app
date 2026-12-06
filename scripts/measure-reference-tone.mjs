// Colour and texture change of an edited photo against its original, per face region, for the reference keys that change
// tone rather than shape ("준비 중" groups: blemishes, eyes, teeth, make-up, hair, hands).
//   scripts/isolated.sh env IMGGEN2_CHROMIUM=<executable> node --import tsx scripts/measure-reference-tone.mjs <out> \
//     --original references/retouch-reference/originals/juri-frontal.png [--edited a.png,b.png] [--noise]
// Regions come from the original's face landmarks (skinGeometry rings: lips, eyes, iris circle, brows, face oval minus
// those) and the detector's person mask (person outside the face oval, background). Per region: pixel count, mean
// CIELAB shift (dL, da, db), L standard deviation ratio (flattening), high-frequency L energy ratio (texture removal,
// L minus a 5x5 box blur) and the share of pixels whose largest channel change exceeds 8. --noise measures the floor:
// the original against itself re-encoded as JPEG 92 and as PNG. Writes report.json and report.md. Nothing leaves
// loopback.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import sharp from "sharp";
import { createHarness } from "./reference-parity/harness.mjs";
import { BROW_LEFT, BROW_RIGHT, EYE_LEFT, EYE_RIGHT, FACE_OVAL, LIPS_OUTER } from "../ui/src/lib/retouch/skinGeometry.ts";

const args = process.argv.slice(2);
const out = resolve(args[0] ?? "output/reference-tone");
const option = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const originalPath = resolve(option("--original") ?? "references/retouch-reference/originals/juri-frontal.png");
const edited = (option("--edited") ?? "").split(",").filter(Boolean).map((p) => resolve(p));
const noise = args.includes("--noise");
await mkdir(out, { recursive: true });

async function rgb(input) {
  const { data, info } = await sharp(input).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/** sRGB (0..255) to CIELAB, D65. */
function lab(r, g, b) {
  const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const R = lin(r), G = lin(g), B = lin(b);
  const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
  const x = f((0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047), y = f(0.2126 * R + 0.7152 * G + 0.0722 * B), z = f((0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

function labImage(img) {
  const n = img.width * img.height, L = new Float32Array(n), A = new Float32Array(n), B = new Float32Array(n);
  for (let i = 0; i < n; i += 1) { const [l, a, b] = lab(img.data[i * 3], img.data[i * 3 + 1], img.data[i * 3 + 2]); L[i] = l; A[i] = a; B[i] = b; }
  return { L, A, B };
}

/** L minus its 5x5 box mean (separable). */
function highPass(L, w, h) {
  const tmp = new Float32Array(L.length), outp = new Float32Array(L.length);
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
    let s = 0, c = 0;
    for (let k = -2; k <= 2; k += 1) { const xx = x + k; if (xx >= 0 && xx < w) { s += L[y * w + xx]; c += 1; } }
    tmp[y * w + x] = s / c;
  }
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
    let s = 0, c = 0;
    for (let k = -2; k <= 2; k += 1) { const yy = y + k; if (yy >= 0 && yy < h) { s += tmp[yy * w + x]; c += 1; } }
    outp[y * w + x] = L[y * w + x] - s / c;
  }
  return outp;
}

function polygonMask(points, w, h) {
  const mask = new Uint8Array(w * h);
  const ys = points.map((p) => p.y);
  for (let y = Math.max(0, Math.floor(Math.min(...ys))); y <= Math.min(h - 1, Math.ceil(Math.max(...ys))); y += 1) {
    const xs = [];
    for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
      const a = points[i], b = points[j];
      if ((a.y > y + 0.5) !== (b.y > y + 0.5)) xs.push(a.x + (y + 0.5 - a.y) * (b.x - a.x) / (b.y - a.y));
    }
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) for (let x = Math.max(0, Math.ceil(xs[k])); x <= Math.min(w - 1, Math.floor(xs[k + 1])); x += 1) mask[y * w + x] = 1;
  }
  return mask;
}

function circleMask(c, r, w, h) {
  const mask = new Uint8Array(w * h);
  for (let y = Math.max(0, Math.floor(c.y - r)); y <= Math.min(h - 1, Math.ceil(c.y + r)); y += 1)
    for (let x = Math.max(0, Math.floor(c.x - r)); x <= Math.min(w - 1, Math.ceil(c.x + r)); x += 1)
      if (Math.hypot(x - c.x, y - c.y) <= r) mask[y * w + x] = 1;
  return mask;
}

const union = (...masks) => masks.reduce((acc, m) => { for (let i = 0; i < m.length; i += 1) if (m[i]) acc[i] = 1; return acc; }, new Uint8Array(masks[0].length));
const minus = (a, b) => a.map((v, i) => (v && !b[i] ? 1 : 0));

const original = await rgb(originalPath);
const { width: W, height: H } = original;
const harness = await createHarness({ sourcePath: originalPath, kinds: ["face", "segmentation"] });
let regions;
try {
  const detection = await harness.detectBytes("original" + (originalPath.endsWith(".png") ? ".png" : ".jpg"), await readFile(originalPath), ["face", "segmentation"]);
  if (!detection.face) throw new Error("no face on the original");
  const pts = detection.face.map(([x, y]) => ({ x: x * W, y: y * H }));
  const ring = (indices) => polygonMask(indices.map((i) => pts[i]), W, H);
  const iris = (center, edge) => circleMask(pts[center], Math.hypot(pts[edge].x - pts[center].x, pts[edge].y - pts[center].y), W, H);
  const oval = ring(FACE_OVAL);
  const lips = ring(LIPS_OUTER), eyes = union(ring(EYE_RIGHT), ring(EYE_LEFT)), brows = union(ring(BROW_RIGHT), ring(BROW_LEFT));
  const irises = union(iris(468, 469), iris(473, 474));
  const person = new Uint8Array(W * H);
  if (detection.person) {
    const p = new Float32Array(Uint8Array.from(Buffer.from(detection.person.data, "base64")).buffer);
    for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) {
      const sx = Math.min(detection.person.width - 1, Math.floor(x / W * detection.person.width));
      const sy = Math.min(detection.person.height - 1, Math.floor(y / H * detection.person.height));
      person[y * W + x] = p[sy * detection.person.width + sx] > 0.5 ? 1 : 0;
    }
  }
  regions = {
    faceSkin: minus(minus(minus(minus(oval, lips), eyes), brows), irises), lips, eyeWhites: minus(eyes, irises), iris: irises, brows,
    personOutsideFace: minus(person, oval), background: person.map((v) => (v ? 0 : 1)),
  };
} finally {
  harness.assertLoopbackOnly();
  await harness.close();
}

const base = labImage(original);
const baseHigh = highPass(base.L, W, H);

function compare(img) {
  if (img.width !== W || img.height !== H) throw new Error("size mismatch");
  const lab2 = labImage(img), high = highPass(lab2.L, W, H);
  const result = {};
  for (const [name, mask] of Object.entries(regions)) {
    let n = 0, dL = 0, da = 0, db = 0, changed = 0, m0 = 0, m1 = 0, s0 = 0, s1 = 0, e0 = 0, e1 = 0;
    for (let i = 0; i < mask.length; i += 1) {
      if (!mask[i]) continue;
      n += 1;
      dL += lab2.L[i] - base.L[i]; da += lab2.A[i] - base.A[i]; db += lab2.B[i] - base.B[i];
      m0 += base.L[i]; m1 += lab2.L[i]; s0 += base.L[i] ** 2; s1 += lab2.L[i] ** 2;
      e0 += baseHigh[i] ** 2; e1 += high[i] ** 2;
      const d = Math.max(Math.abs(img.data[i * 3] - original.data[i * 3]), Math.abs(img.data[i * 3 + 1] - original.data[i * 3 + 1]), Math.abs(img.data[i * 3 + 2] - original.data[i * 3 + 2]));
      if (d > 8) changed += 1;
    }
    if (!n) { result[name] = null; continue; }
    const sd0 = Math.sqrt(Math.max(0, s0 / n - (m0 / n) ** 2)), sd1 = Math.sqrt(Math.max(0, s1 / n - (m1 / n) ** 2));
    const r = (v) => Math.round(v * 1000) / 1000;
    result[name] = { pixels: n, dL: r(dL / n), da: r(da / n), db: r(db / n), sdRatio: r(sd0 ? sd1 / sd0 : 1), highRatio: r(e0 ? Math.sqrt(e1 / e0) : 1), changed: r(changed / n) };
  }
  return result;
}

const rows = [];
if (noise) {
  rows.push({ name: "noise: JPEG 92", regions: compare(await rgb(await sharp(originalPath).jpeg({ quality: 92 }).toBuffer())) });
  rows.push({ name: "noise: PNG", regions: compare(await rgb(await sharp(originalPath).png().toBuffer())) });
}
for (const path of edited) rows.push({ name: basename(path), regions: compare(await rgb(path)) });

await writeFile(join(out, "report.json"), JSON.stringify({ original: originalPath, size: { width: W, height: H }, rows }, null, 1));
const lines = ["# the reference 색조 대조", "", `원본 ${basename(originalPath)} (${W}x${H}). dL·da·db는 CIELAB 평균 변화, sd는 L 표준편차 비율, high는 고주파 L 에너지 비율(1이면 그대로, 작으면 매끄러워짐), changed는 채널 최대 차 8 초과 비율이다.`, ""];
for (const row of rows) {
  lines.push(`## ${row.name}`, "", "| 영역 | 픽셀 | dL | da | db | sd | high | changed |", "| --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const [name, v] of Object.entries(row.regions)) lines.push(v ? `| ${name} | ${v.pixels} | ${v.dL} | ${v.da} | ${v.db} | ${v.sdRatio} | ${v.highRatio} | ${v.changed} |` : `| ${name} | 0 | - | - | - | - | - | - |`);
  lines.push("");
}
await writeFile(join(out, "report.md"), lines.join("\n") + "\n");
console.log(lines.join("\n"));
