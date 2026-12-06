#!/usr/bin/env node
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseCube, toRgba8LayerArray, layerIndexFor, sampleLutTrilinear } from "../ui/src/lib/retouch/filterLut.ts";

const [cubeDir, refPath, outPath] = process.argv.slice(2);
if (!cubeDir || !refPath || !outPath) {
  console.error("usage: verify-retouch-filter-lut.mjs <cube dir> <reference .mjs> <out json>");
  process.exit(2);
}
const ref = await import(pathToFileURL(refPath).href);
const files = readdirSync(cubeDir).filter((n) => n.endsWith(".cube")).sort();
const report = { cubeDir, reference: refPath, count: files.length, ok: true, files: [] };
for (const name of files) {
  const text = readFileSync(join(cubeDir, name), "utf8");
  const mine = parseCube(text);
  const theirs = ref.parseCube(text);
  const mineRgba = toRgba8LayerArray(mine);
  const theirRgba = ref.toRgba8LayerArray(theirs);
  let floatDiff = 0;
  for (let i = 0; i < mine.values.length; i += 1) if (mine.values[i] !== theirs.values[i]) floatDiff += 1;
  let byteDiff = mineRgba.length === theirRgba.length ? 0 : -1;
  if (byteDiff === 0) for (let i = 0; i < mineRgba.length; i += 1) if (mineRgba[i] !== theirRgba[i]) byteDiff += 1;
  let latticeDiff = 0;
  for (let i = 0; i < 262144; i += 97) {
    const r = i % 64, g = Math.floor(i / 64) % 64, b = Math.floor(i / 4096);
    const off = layerIndexFor(64, r, g, b);
    const s = sampleLutTrilinear(mineRgba, r / 63, g / 63, b / 63);
    for (let k = 0; k < 3; k += 1) if (Math.abs(s[k] - mineRgba[off + k] / 255) > 1e-9) latticeDiff += 1;
  }
  const sha256 = createHash("sha256").update(mineRgba).digest("hex");
  const refSha = createHash("sha256").update(theirRgba).digest("hex");
  const ok = mine.size === theirs.size && floatDiff === 0 && byteDiff === 0 && latticeDiff === 0 && sha256 === refSha;
  if (!ok) report.ok = false;
  report.files.push({ name, floatDiff, byteDiff, latticeDiff, rgbaBytes: mineRgba.length, rgbaSha256: sha256, ok });
}
report.passed = report.files.filter((f) => f.ok).length;
writeFileSync(outPath, JSON.stringify(report, null, 1) + "\n");
console.log("passed=" + report.passed + "/" + report.count + " ok=" + report.ok + " json=" + outPath);
if (!report.ok || report.count !== 49) process.exitCode = 1;
