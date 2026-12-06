// Runs face keys at both ends on photos that have no the reference reference: does the detector find a face, does the map stay unfolded.
//   scripts/isolated.sh env IMGGEN2_CHROMIUM=<executable> node scripts/reference-parity/stability.mjs <out> <image> [<image> ...]
// Writes one contact sheet per image and report.json. Needs `npm run ui:build` first; nothing leaves loopback.
import { mkdir, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import sharp from "sharp";
import { createHarness } from "./harness.mjs";

const [outArg, ...images] = process.argv.slice(2);
if (!outArg || !images.length) throw new Error("usage: stability.mjs <out> <image> [<image> ...]");
const out = resolve(outArg);
await mkdir(out, { recursive: true });

const KEYS = (process.env.STABILITY_KEYS ?? "faceSize,headZoom").split(",");
const MIN_JACOBIAN = 0.25;

function minJacobian({ width, height, data }) {
  const at = (x, y, axis) => data[(y * width + x) * 2 + axis];
  let lowest = Infinity, folded = 0;
  for (let y = 1; y < height - 1; y += 1) for (let x = 1; x < width - 1; x += 1) {
    const xx = (at(x + 1, y, 0) - at(x - 1, y, 0)) * width / 2, xy = (at(x, y + 1, 0) - at(x, y - 1, 0)) * height / 2;
    const yx = (at(x + 1, y, 1) - at(x - 1, y, 1)) * width / 2, yy = (at(x, y + 1, 1) - at(x, y - 1, 1)) * height / 2;
    const determinant = xx * yy - xy * yx;
    lowest = Math.min(lowest, determinant);
    if (determinant <= 0) folded += 1;
  }
  return { lowest, folded };
}

async function sheet(name, tiles) {
  const scaled = await Promise.all(tiles.map((bytes) => sharp(bytes).resize({ height: 640 }).toBuffer()));
  const width = (await sharp(scaled[0]).metadata()).width;
  await sharp({ create: { width: width * scaled.length, height: 640, channels: 3, background: "#000" } })
    .composite(scaled.map((input, index) => ({ input, left: index * width, top: 0 }))).png().toFile(join(out, `${name}.png`));
}

const report = [];
for (const image of images) {
  const name = `${basename(dirname(image))}-${basename(image, extname(image))}`;
  const row = { image, name, faces: 0, keys: [], error: null };
  report.push(row);
  let harness = null;
  try {
    harness = await createHarness({ sourcePath: resolve(image), kinds: ["face", "pose", "segmentation"] });
    row.faces = harness.info.source?.faces ?? harness.info.source?.face?.length ?? null;
    const tiles = [await harness.renderPng({ faceValues: {} })];
    for (const key of KEYS) for (const value of [-100, 100]) {
      const field = await harness.warpField({ faceValues: { [key]: value } });
      const stats = field ? minJacobian(field) : { lowest: null, folded: 0 };
      row.keys.push({ key, value, moved: Boolean(field), minJacobian: stats.lowest, folded: stats.folded, pass: Boolean(field) && stats.folded === 0 && stats.lowest >= MIN_JACOBIAN });
      tiles.push(await harness.renderPng({ faceValues: { [key]: value } }));
    }
    await sheet(name, tiles);
  } catch (error) {
    row.error = error instanceof Error ? error.message : String(error);
  } finally {
    await harness?.close();
  }
}
await writeFile(join(out, "report.json"), JSON.stringify(report, null, 1));
for (const row of report) console.log(row.name, "faces", row.faces, row.error ?? row.keys.map((k) => `${k.key}${k.value}:${k.pass ? "ok" : "FAIL"}(${k.minJacobian?.toFixed(2)})`).join(" "));
