// Packs large real-photo detections (long-edge-over-2048 JPEG, rotated EXIF JPEG, HEIC) through the same web
// detector path as packDetect.mjs (plan heituz-mobile-m1-engine-plan-20261126.md 8.2 G3/D1), into a standalone
// baseline directory and manifest for mobile compareDetect runs. Existing golden files and constants are untouched.
//   scripts/isolated.sh env IMGGEN2_CHROMIUM="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
//     node scripts/retouch-golden/packDetectLarge.mjs --inputs DIR --out DIR --manifest PATH
// Needs `npm run ui:build` first. A sample whose detection fails (expected for HEIC in headless Chrome) is recorded
// with detectionError and gets no .detect.bin, so the failure stays visible instead of silently passing.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHarness } from "../reference-parity/harness.mjs";
import { encodeDetection, sha256 } from "./detectBin.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const FORMAT = "imggen2.retouchGolden.detect.v1";
const KINDS = ["face", "pose", "segmentation"];

const fail = (message) => { throw new Error(message); };

function arg(name, argv) {
  const at = argv.indexOf(name);
  const value = argv[at + 1];
  if (at < 0 || !value || value.startsWith("--")) fail(`missing value for ${name}`);
  return resolve(value);
}

/** Width and height of a PNG or JPEG straight from the header (what the file says, before any orientation). */
function fileSize(bytes, extension) {
  if (extension === ".heic" || extension === ".heif") return null;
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

function modelHashes() {
  const listed = JSON.parse(readFileSync(join(ROOT, "ui/public/retouch/manifest.json"), "utf8")).files.filter((file) => file.path.startsWith("models/"));
  return listed.map((file) => {
    const actual = sha256(readFileSync(join(ROOT, "ui/dist/retouch", file.path)));
    if (actual !== file.sha256) fail(`${file.path} sha256 ${actual} differs from ui/public/retouch/manifest.json`);
    return { path: file.path, sha256: actual };
  });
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

export function readOptions(argv) {
  const inputsDir = arg("--inputs", argv);
  const outDir = arg("--out", argv);
  const manifestPath = arg("--manifest", argv);
  if (existsSync(manifestPath)) fail(`manifest already exists: ${manifestPath}`);
  const files = readdirSync(inputsDir, { withFileTypes: true }).filter((entry) =>
    entry.isFile() && /\.(jpg|jpeg|png|heic|heif)$/i.test(entry.name)).map((entry) => entry.name).sort();
  if (!files.length) fail(`no image inputs in ${inputsDir}`);
  const ids = files.map((name) => name.slice(0, -extname(name).length));
  if (new Set(ids).size !== ids.length) fail("duplicate image names without extension");
  if (ids.some((id) => join(outDir, `${id}.detect.bin`) === manifestPath)) fail("manifest conflicts with a detection file");
  mkdirSync(outDir, { recursive: true });
  if (readdirSync(outDir).length) fail(`output directory must be empty: ${outDir}`);
  return { inputsDir, outDir, manifestPath, files };
}

async function packSample(harness, outDir, path, name) {
  const bytes = readFileSync(path);
  const extension = extname(name).toLowerCase();
  const id = name.slice(0, -extension.length);
  const entry = { id, source: path, sourceSha256: sha256(bytes), sourceBytes: bytes.length, fileSize: fileSize(bytes, extension) };
  let raw;
  try {
    raw = await harness.detectRawBytes(name, bytes, KINDS);
  } catch (error) {
    if ((extension !== ".heic" && extension !== ".heif") || !error.message.includes('"kind":"decode"')) throw error;
    return { ...entry, detectionError: "The desktop detector could not decode the HEIF input." };
  }
  const bin = encodeDetection(toDetectionResult(raw));
  const binPath = `${id}.detect.bin`;
  const digest = sha256(bin);
  writeFileSync(join(outDir, binPath), bin, { flag: "wx" });
  return {
    ...entry, original: raw.original, input: raw.input, faceCount: raw.faces.length, poseCount: raw.poses.length,
    cropCount: raw.faceSegmentations.length, bin: { path: binPath, bytes: bin.length, sha256: digest },
  };
}

async function main() {
  const { inputsDir, outDir, manifestPath, files } = readOptions(process.argv.slice(2));
  const models = modelHashes();
  const harness = await createHarness({ sourcePath: join(inputsDir, files[0]), kinds: KINDS });
  const entries = [];
  let blockedRequests;
  try {
    for (const name of files) {
      const entry = await packSample(harness, outDir, join(inputsDir, name), name);
      console.log(`${entry.id}: ${entry.detectionError ?? entry.bin.sha256}`);
      entries.push(entry);
    }
    blockedRequests = harness.assertLoopbackOnly().length;
  } finally {
    await harness.close();
  }
  const manifest = {
    format: FORMAT,
    header: { generator: "scripts/retouch-golden/packDetectLarge.mjs", binFormat: "see the comment at the top of packDetect.mjs", models },
    samples: entries,
  };
  mkdirSync(dirname(manifestPath), { recursive: true });
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 1)}\n`, { flag: "wx" });
  console.log(`blocked external request attempts: ${blockedRequests}`);
  console.log(`wrote ${entries.length} samples to ${outDir} and ${manifestPath}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
