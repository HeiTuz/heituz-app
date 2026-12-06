// Packs real-photo detections (the web MediaPipe detector, run by scripts/reference-parity/harness.mjs in headless Chromium) into
// `.detect.bin` files and a manifest, so Rust warp cases and the phone detector can be compared on real input (plan 6.2, 8.2 G3).
//   scripts/isolated.sh env IMGGEN2_CHROMIUM="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" node scripts/retouch-golden/packDetect.mjs
//   --out DIR       where the .bin files (and the EXIF test copy) go; default output/retouch-golden/detect
//   --generated DIR the 12 generated photos (isolated.sh gives a throwaway HOME, so pass /Users/<you>/exports/imggen2-mobile-spec-probe-20261125/generated)
//   --manifest PATH where the manifest goes; default tests/fixtures/retouch-golden/detect-manifest.json
// Needs `npm run ui:build` first. Exits 1 when a photo hash, the model hashes, the original size, the face order, the
// loopback-only record or a landmark count is off. Run it twice with different --out/--manifest and diff to prove determinism.
//
// .detect.bin, little endian, f64 8-aligned (version 1):
//   0   "HTRD" | u32 version | u32 original_w, original_h (after EXIF orientation) | u32 input_w, input_h
//   24  u32 kinds (face 1, pose 2, segmentation 4: requested kinds, so null and "none found" differ) | u32 face_count | u32 pose_count
//   36  u32 mask_w, mask_h (0 when there is no global mask) | u32 crop_count (the header is 48 bytes)
//   48  faces: face_count x 478 x (x, y) f64, left to right | poses: pose_count x 33 x (x, y, visibility) f64, NaN = no visibility
//       global mask: 6 x mask_w x mask_h f32 in SEGMENT_CLASSES order
//       crops: u32 face_index | f32 left, top, width, height | u32 mask_w, mask_h | u32 0 (32 bytes), then 6 x mask_w x mask_h f32
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHarness } from "../reference-parity/harness.mjs";
import { encodeDetection, sha256 } from "./detectBin.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const FORMAT = "imggen2.retouchGolden.detect.v1";
const KINDS = ["face", "pose", "segmentation"];
const REPO_DIR = "references/retouch-reference/originals";
const GENERATED_DIR = "exports/imggen2-mobile-spec-probe-20261125/generated"; // relative to the home directory
const REPO_PHOTOS = [
  ["juri-frontal", "juri-frontal.png", "8d8d43afba215d44"],
  ["xiaolan-frontal", "xiaolan-frontal.png", "0cdfd15ee7702908"],
  ["juri-fullbody-standing", "juri-fullbody-standing.png", "d46512a9c2d1df2f"],
  ["juri-fullbody-seated", "juri-fullbody-seated.jpg", "33df8a20d09bdc26"],
];
const GENERATED_PHOTOS = [
  ["A1", "1547665378218b01"], ["A2", "42a11323630977b9"], ["A3", "178748da2549adfd"], ["A4", "20cac7fc20c33845"],
  ["A5", "38a956df1ea2673e"], ["A6", "da45232dde17248a"], ["B1", "b835fd6fa0a06217"], ["B2", "25561ee0953dd522"],
  ["B3", "afe0dfe420ef5f67"], ["B4", "e9c72470def84333"], ["B5", "983037f26f96f87d"], ["B6", "f35a833203ff7d2f"],
];
const TWO_PEOPLE = new Set(["A6", "B6"]);
const ORIENTATION = 6; // EXIF 5-8 swap width and height

const fail = (message) => { throw new Error(message); };

function arg(name, fallback) {
  const at = process.argv.indexOf(name);
  return at >= 0 ? resolve(process.argv[at + 1]) : resolve(ROOT, fallback);
}

/** Width and height of a PNG or JPEG straight from the header (what the file says, before any orientation). */
function fileSize(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0) === 0x89504e47) return { width: view.getUint32(16), height: view.getUint32(20) };
  let offset = 2;
  while (offset + 9 < bytes.length) {
    const marker = bytes[offset + 1];
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { width: view.getUint16(offset + 7), height: view.getUint16(offset + 5) };
    offset += 2 + view.getUint16(offset + 2);
  }
  return fail("no JPEG frame header");
}

/** The seated JPEG with only an EXIF orientation tag added (APP1 right after SOI); the pixels are untouched. */
function withOrientation(jpeg, orientation) {
  const tiff = Buffer.alloc(32); // "Exif" + TIFF header + one 12-byte entry + the zero next-IFD offset
  tiff.write("Exif\0\0", 0, "latin1");
  tiff.write("MM", 6, "latin1");
  tiff.writeUInt16BE(0x2a, 8);
  tiff.writeUInt32BE(8, 10);
  tiff.writeUInt16BE(1, 14); // one IFD entry: tag 0x0112, SHORT, count 1
  tiff.writeUInt16BE(0x0112, 16);
  tiff.writeUInt16BE(3, 18);
  tiff.writeUInt32BE(1, 20);
  tiff.writeUInt16BE(orientation, 24);
  const segment = Buffer.alloc(4);
  segment.writeUInt16BE(0xffe1, 0);
  segment.writeUInt16BE(tiff.length + 2, 2);
  return Buffer.concat([jpeg.subarray(0, 2), segment, tiff, jpeg.subarray(2)]);
}

/** The harness result (detectRaw: tuples, base64 mask planes) as the DetectionResult detectBin.mjs encodes. */
function toDetectionResult(raw) {
  const planes = (masks) => ({ ...masks, classes: masks.classes.map((b64) => { const bytes = Buffer.from(b64, "base64"); return new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length)); }) });
  return {
    imageId: "packed", original: raw.original, input: raw.input, kinds: raw.kinds,
    faces: raw.faces.map((face) => face.map(([x, y]) => ({ x, y, z: 0 }))),
    poses: raw.poses.map((pose) => pose.map(([x, y, visibility]) => ({ x, y, z: 0, visibility }))),
    segmentation: raw.segmentation ? planes(raw.segmentation) : null,
    faceSegmentations: raw.faceSegmentations.map((crop) => ({ ...crop, masks: planes(crop.masks) })),
  };
}

function modelHashes() {
  const listed = JSON.parse(readFileSync(join(ROOT, "ui/public/retouch/manifest.json"), "utf8")).files.filter((file) => file.path.startsWith("models/"));
  return listed.map((file) => {
    const actual = sha256(readFileSync(join(ROOT, "ui/dist/retouch", file.path))); // what the harness serves
    if (actual !== file.sha256) fail(`${file.path} sha256 ${actual} differs from ui/public/retouch/manifest.json`);
    return { path: file.path, sha256: actual };
  });
}

const centerX = (face) => face.reduce((sum, [x]) => sum + x, 0) / face.length;

/** The photos to pack: the repo originals, the generated twelve, and the seated one with an EXIF orientation tag (written to outDir). */
function loadSamples(generatedDir, outDir) {
  const samples = [
    ...REPO_PHOTOS.map(([id, file, prefix]) => ({ id, from: `${REPO_DIR}/${file}`, path: join(ROOT, REPO_DIR, file), prefix })),
    ...GENERATED_PHOTOS.map(([id, prefix]) => ({ id, from: `~/${GENERATED_DIR}/${id}.png`, path: join(generatedDir, `${id}.png`), prefix })),
  ];
  for (const sample of samples) {
    sample.bytes = readFileSync(sample.path);
    sample.name = basename(sample.path);
    sample.size = fileSize(sample.bytes);
    sample.expected = sample.size;
    sample.sha256 = sha256(sample.bytes);
    if (!sample.sha256.startsWith(sample.prefix)) fail(`${sample.id}: sha256 ${sample.sha256} does not start with ${sample.prefix}`);
  }
  const seated = samples.find((sample) => sample.id === "juri-fullbody-seated");
  const rotated = withOrientation(seated.bytes, ORIENTATION);
  const rotatedPath = join(outDir, "juri-fullbody-seated-orient6.jpg");
  writeFileSync(rotatedPath, rotated);
  samples.push({ id: "juri-fullbody-seated-orient6", from: "derived from juri-fullbody-seated.jpg (EXIF orientation 6 added)", path: rotatedPath, name: "juri-fullbody-seated-orient6.jpg", bytes: rotated, sha256: sha256(rotated),
    size: fileSize(rotated), expected: { width: seated.size.height, height: seated.size.width } });
  return samples;
}

/** Detects one photo, checks it, writes its .detect.bin and returns its manifest entry. */
async function packSample(harness, sample, outDir) {
  const raw = await harness.detectRawBytes(sample.name, sample.bytes, KINDS);
  if (raw.original.width !== sample.expected.width || raw.original.height !== sample.expected.height) {
    fail(`${sample.id}: original ${raw.original.width}x${raw.original.height}, want ${sample.expected.width}x${sample.expected.height}`);
  }
  const centers = raw.faces.map(centerX);
  if (centers.some((value, i) => i > 0 && value < centers[i - 1])) fail(`${sample.id}: faces are not left to right (${centers.join(", ")})`);
  if (TWO_PEOPLE.has(sample.id) && raw.faces.length < 2) fail(`${sample.id}: expected two faces, found ${raw.faces.length}`);
  const bin = encodeDetection(toDetectionResult(raw));
  writeFileSync(join(outDir, `${sample.id}.detect.bin`), bin);
  console.log(`${sample.id}: faces ${raw.faces.length} poses ${raw.poses.length} crops ${raw.faceSegmentations.length} original ${raw.original.width}x${raw.original.height} sha ${sha256(bin).slice(0, 16)}`);
  return {
    id: sample.id, source: sample.from, sourceSha256: sample.sha256, sourceBytes: sample.bytes.length,
    fileSize: sample.size, original: raw.original, input: raw.input, faceCount: raw.faces.length, poseCount: raw.poses.length,
    faceCentersX: centers.map((value) => Number(value.toFixed(4))), cropCount: raw.faceSegmentations.length,
    bin: { path: `${sample.id}.detect.bin`, bytes: bin.length, sha256: sha256(bin) },
  };
}

async function main() {
  const outDir = arg("--out", "output/retouch-golden/detect");
  const manifestPath = arg("--manifest", "tests/fixtures/retouch-golden/detect-manifest.json");
  const generatedDir = arg("--generated", join(homedir(), GENERATED_DIR));
  mkdirSync(outDir, { recursive: true });
  const models = modelHashes();
  const samples = loadSamples(generatedDir, outDir);
  const harness = await createHarness({ sourcePath: samples[0].path, kinds: KINDS });
  const entries = [];
  try {
    for (const sample of samples) entries.push(await packSample(harness, sample, outDir));
    if (harness.external.length) fail(`external requests recorded: ${harness.external.join(", ")}`);
  } finally {
    await harness.close();
  }
  console.log(`external requests: ${harness.external.length}`);
  const manifest = { format: FORMAT, header: { generator: "scripts/retouch-golden/packDetect.mjs", binFormat: "see the comment at the top of the generator", models }, samples: entries };
  mkdirSync(dirname(manifestPath), { recursive: true });
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 1)}\n`);
  console.log(`wrote ${entries.length} samples to ${outDir} and ${manifestPath}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
